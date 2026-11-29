/**
 * After switching to a different Firebase project, every person gets a NEW user ID, so the data saved
 * under their OLD ID (connected accounts, posts, plan, usage) would look empty to them.
 * This script moves it over. People are matched by e-mail: each person signs in once on the new site
 * (which creates a second app_users row with the same e-mail), then run:
 *
 *   npx tsx scripts/remap-user-ids.ts            # dry run: shows who would be moved
 *   npx tsx scripts/remap-user-ids.ts --apply    # moves everything in one transaction
 *
 * Saved account tokens are encrypted for their owner, so they are re-encrypted for the new ID
 * (needs the same SOCIAL_TOKEN_KEY). Needs DIRECT_URL (Supabase connection string) in .env.
 */
import pg from 'pg';
import { decryptSocialToken, encryptSocialToken } from '../backend/socialCrypto.ts';

try { process.loadEnvFile(); } catch { /* variables may come from the shell */ }
const apply = process.argv.includes('--apply');
if (!process.env.DIRECT_URL) throw new Error('Set DIRECT_URL in .env.');
const client = new pg.Client({ connectionString: process.env.DIRECT_URL, ssl: { rejectUnauthorized: false } });
await client.connect();

const users = (await client.query('select uid, email, first_seen_at from public.app_users where email is not null order by first_seen_at')).rows;
const byEmail = new Map<string, { uid: string; first_seen_at: string }[]>();
for (const u of users) byEmail.set(u.email.toLowerCase(), [...(byEmail.get(u.email.toLowerCase()) || []), u]);
const moves = [...byEmail.entries()].filter(([, list]) => list.length === 2).map(([email, [oldUser, newUser]]) => ({ email, from: oldUser.uid as string, to: newUser.uid as string }));
const waiting = [...byEmail.entries()].filter(([, list]) => list.length === 1).map(([email]) => email);
const ownerTables = ['social_folders', 'social_assets', 'social_images', 'social_posts', 'social_deliveries', 'social_accounts', 'social_meta_configs', 'social_r2_configs'];
const uidTables = ['usage_events', 'usage_daily'];

console.log(`${apply ? 'APPLYING' : 'DRY RUN'}: ${moves.length} person(s) to move, ${waiting.length} not signed in on the new site yet.`);
for (const m of moves) {
  const counts: string[] = [];
  for (const t of ownerTables) { const n = (await client.query(`select count(*)::int n from public.${t} where owner_uid=$1`, [m.from])).rows[0].n; if (n) counts.push(`${t} ${n}`); }
  for (const t of uidTables) { const n = (await client.query(`select count(*)::int n from public.${t} where uid=$1`, [m.from])).rows[0].n; if (n) counts.push(`${t} ${n}`); }
  console.log(`  ${m.email}: ${m.from.slice(0, 6)}… → ${m.to.slice(0, 6)}…  (${counts.join(', ') || 'no data'})`);
}
if (waiting.length) console.log(`  not signed in yet: ${waiting.join(', ')}`);
if (!apply) { console.log('\nNothing was changed. Run again with --apply to move the data.'); await client.end(); process.exit(0); }
if (!moves.length) { console.log('\nNothing to move yet: sign in once on the new site first.'); await client.end(); process.exit(0); }

try {
  await client.query('begin');
  // Foreign keys name the old ID in several tables at once; they are checked again when the
  // transaction ends because every table is moved before it commits.
  await client.query('set local session_replication_role = replica');
  for (const m of moves) {
    // Tokens are encrypted for their owner's ID: decrypt with the old ID, encrypt for the new one.
    for (const [table, column] of [['social_accounts', 'token_enc'], ['social_meta_configs', 'payload_enc'], ['social_r2_configs', 'payload_enc']] as const) {
      const rows = (await client.query(`select ${table === 'social_accounts' ? 'id' : 'id'} as id, ${column} as enc from public.${table} where owner_uid=$1`, [m.from])).rows;
      for (const r of rows) await client.query(`update public.${table} set ${column}=$1 where id=$2`, [encryptSocialToken(decryptSocialToken(r.enc, m.from), m.to), r.id]);
    }
    await client.query('delete from public.social_oauth_sessions where owner_uid=$1', [m.from]);
    // The new sign-in created an empty profile; the old one (with plan and history) takes its place.
    await client.query('delete from public.user_access where uid=$1', [m.to]);
    await client.query('delete from public.app_users where uid=$1', [m.to]);
    await client.query('update public.app_users set uid=$2 where uid=$1', [m.from, m.to]);
    await client.query('update public.user_access set uid=$2 where uid=$1', [m.from, m.to]);
    for (const t of uidTables) await client.query(`update public.${t} set uid=$2 where uid=$1`, [m.from, m.to]);
    for (const t of ownerTables) await client.query(`update public.${t} set owner_uid=$2 where owner_uid=$1`, [m.from, m.to]);
    // Settings rows use the owner's ID as their own ID.
    for (const t of ['social_meta_configs', 'social_r2_configs']) await client.query(`update public.${t} set id=$2 where id=$1`, [m.from, m.to]);
    console.log(`  moved ${m.email}`);
  }
  await client.query('commit');
  console.log('\nDone. Each person now sees their accounts, posts and plan on the new site.');
} catch (e) {
  await client.query('rollback');
  console.error('Failed, nothing was changed:', e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
await client.end();
process.exit(process.exitCode ?? 0);
