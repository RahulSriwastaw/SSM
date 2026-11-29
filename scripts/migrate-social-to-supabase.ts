/**
 * Copies the Social Manager's local data (.social-data/social.sqlite) to Supabase, for hosting
 * where the disk is temporary (Render free). Videos and thumbnails stored on this computer are
 * uploaded to the shared cloud bucket (SOCIAL_STORAGE_*) so they keep working after the move.
 *
 *   npx tsx scripts/migrate-social-to-supabase.ts            # dry run: shows what would be copied
 *   npx tsx scripts/migrate-social-to-supabase.ts --apply    # copies (safe to run again)
 *
 * Needs SUPABASE_URL + SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY), the same SOCIAL_TOKEN_KEY
 * the hosted server will use (saved account tokens are encrypted with it), and the schema from
 * supabase_social_schema.sql already applied. Queued posts are copied as cancelled unless
 * --keep-queue is given, so a post is never sent twice by this computer and the hosted server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@supabase/supabase-js';
import { putObjectR2, r2Key, sharedStorageSettings } from '../backend/socialR2.ts';

try { process.loadEnvFile(); } catch { /* variables may come from the shell */ }
const apply = process.argv.includes('--apply'), keepQueue = process.argv.includes('--keep-queue');
const root = path.join(process.cwd(), '.social-data');
const url = process.env.SUPABASE_URL || '', key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY).');
if (!fs.existsSync(path.join(root, 'social.sqlite'))) throw new Error('No local data found at .social-data/social.sqlite.');
const supabase = createClient(url, key, { auth: { persistSession: false } });
const shared = sharedStorageSettings();

// Supabase's own description of each table's columns, so extra local-only fields are dropped.
const spec: any = await (await fetch(`${url}/rest/v1/`, { headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/openapi+json' } })).json();
const columns = (table: string) => new Set(Object.keys(spec?.definitions?.[table]?.properties || {}));

const sqlite = new DatabaseSync(path.join(root, 'social.sqlite'), { readOnly: true });
const rows = (kind: string) => (sqlite.prepare('select body from social_records where kind=?').all(kind) as any[]).map(r => JSON.parse(r.body));
const mediaFile = (storagePath: string, image = false) => path.join(root, 'media', createHash('sha256').update(storagePath).digest('hex') + (image ? (storagePath.endsWith('.png') ? '.png' : '.jpg') : '.mp4'));

const notes: string[] = [];
const plan: Record<string, any[]> = {};
const order = ['social_folders', 'social_accounts', 'social_meta_configs', 'social_r2_configs', 'social_assets', 'social_images', 'social_posts', 'social_deliveries'];
let schemaMissing = false;
for (const table of order) {
  const cols = columns(table);
  if (!cols.size) {
    if (apply) throw new Error(`Supabase has no table ${table}. Apply supabase_social_schema.sql first.`);
    schemaMissing = true;
  }
  plan[table] = rows(table).map(r => cols.size ? Object.fromEntries(Object.entries(r).filter(([k]) => cols.has(k))) : { ...r });
}
if (schemaMissing) notes.push('Supabase does not have the social tables yet: apply supabase_social_schema.sql in the Supabase SQL editor before --apply.');

// Files on this computer go to the shared bucket; without one they cannot follow to the host.
const uploads: { file: string; key: string; type: string; label: string }[] = [];
for (const a of plan.social_assets) {
  if (a.storage_backend === 'r2' || a.status !== 'ready') continue;
  const file = mediaFile(a.storage_path);
  if (shared && fs.existsSync(file)) { uploads.push({ file, key: r2Key(a.storage_path), type: 'video/mp4', label: a.name }); Object.assign(a, { storage_backend: 'r2', storage_bucket: shared.bucket }); }
  else { a.status = 'expired'; notes.push(`Video "${a.name}" is only on this computer and will be marked unavailable${shared ? ' (file missing)' : ' (set SOCIAL_STORAGE_* to move it)'}.`); }
}
for (const i of plan.social_images) {
  if (i.storage_backend === 'r2') continue;
  for (const [p, type] of [[i.storage_path, i.content_type], [i.small_path, 'image/jpeg']] as const) {
    if (!p) continue;
    const file = mediaFile(p, true);
    if (shared && fs.existsSync(file)) uploads.push({ file, key: r2Key(p), type, label: i.name });
  }
  if (shared) Object.assign(i, { storage_backend: 'r2', storage_bucket: shared.bucket });
}
// A post must not be sent twice (by this computer and by the host).
let cancelled = 0;
for (const d of plan.social_deliveries) {
  if (!keepQueue && (d.status === 'queued' || d.status === 'processing')) { d.status = 'cancelled'; d.error = 'Cancelled when moving to the hosted server. Copy it to a draft and schedule it again.'; cancelled++; }
}
if (cancelled) notes.push(`${cancelled} queued deliver${cancelled === 1 ? 'y is' : 'ies are'} copied as cancelled (use --keep-queue to keep them queued; then stop this computer's server first).`);

console.log(`${apply ? 'APPLYING' : 'DRY RUN'} → ${url}`);
for (const table of order) console.log(`  ${table.padEnd(20)} ${plan[table].length} row(s)`);
console.log(`  files to upload       ${uploads.length}${shared ? ` → ${shared.provider} bucket ${shared.bucket}` : ''}`);
for (const n of notes) console.log(`  note: ${n}`);
if (!apply) { console.log('\nNothing was changed. Run again with --apply to copy.'); process.exit(0); }

for (const u of uploads) {
  await putObjectR2(shared!, u.key, new Uint8Array(fs.readFileSync(u.file)), u.type);
  console.log(`  uploaded ${u.label}`);
}
for (const table of order) {
  if (!plan[table].length) continue;
  const conflict = table === 'social_meta_configs' || table === 'social_r2_configs' ? 'owner_uid' : 'id';
  for (let i = 0; i < plan[table].length; i += 200) {
    const { error } = await supabase.from(table).upsert(plan[table].slice(i, i + 200), { onConflict: conflict });
    if (error) throw new Error(`Copying ${table} failed: ${error.message}`);
  }
  console.log(`  copied ${table}`);
}
console.log('\nDone. Start the hosted server with the same SOCIAL_TOKEN_KEY and SOCIAL_STORAGE_DRIVER=supabase.');
process.exit(0);
