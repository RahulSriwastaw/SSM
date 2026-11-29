import { loadOwnR2Settings, loadR2Settings, r2Key, s3Request, saveR2Settings, sharedStorageSettings, type R2Settings } from './socialR2.js';

/**
 * Keeps cloud video storage inside the free plan (Backblaze B2: 10 GB).
 *
 * When the bucket reaches `cleanupAtGb` (default 9 GB), the oldest videos that no queued, sending
 * or draft post still needs are deleted until usage is back to `cleanupAtGb − 1 GB`. Thumbnails
 * nothing uses any more go the same way. Before measuring, space that is billed but invisible is
 * freed: B2 keeps a hidden old version when a file is deleted, and unfinished multipart uploads
 * keep their parts — both count towards the 10 GB.
 */
const GB = 1024 ** 3;
const PREFIXES = ['textextract/', '_textextract-check/'];
export interface QuotaSettings { limitGb: number; cleanupAtGb: number; enabled: boolean }
export const DEFAULT_QUOTA: QuotaSettings = { limitGb: 10, cleanupAtGb: 9, enabled: true };
export function quotaOf(s?: R2Settings & { quota?: Partial<QuotaSettings> }): QuotaSettings {
  // Shared (environment) storage takes its limits from the environment too.
  const env = s?.shared ? { limitGb: Number(process.env.SOCIAL_STORAGE_LIMIT_GB) || DEFAULT_QUOTA.limitGb, cleanupAtGb: Number(process.env.SOCIAL_STORAGE_CLEANUP_AT_GB) || DEFAULT_QUOTA.cleanupAtGb, enabled: process.env.SOCIAL_STORAGE_AUTO_CLEANUP !== 'false' } : {};
  const q = { ...DEFAULT_QUOTA, ...(s?.quota || {}), ...env };
  const limitGb = Math.min(10000, Math.max(1, Number(q.limitGb) || 10));
  return { limitGb, cleanupAtGb: Math.min(limitGb, Math.max(0.5, Number(q.cleanupAtGb) || limitGb * 0.9)), enabled: q.enabled !== false };
}
export function validateQuota(input: any): QuotaSettings {
  const limitGb = Number(input?.limitGb), cleanupAtGb = Number(input?.cleanupAtGb);
  if (!Number.isFinite(limitGb) || limitGb < 1 || limitGb > 10000) throw new Error('Storage limit must be between 1 and 10,000 GB.');
  if (!Number.isFinite(cleanupAtGb) || cleanupAtGb < 0.5 || cleanupAtGb > limitGb) throw new Error('Clean-up point must be at least 0.5 GB and not above the storage limit.');
  return { limitGb, cleanupAtGb, enabled: input?.enabled !== false };
}

const tag = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map(m => m[1]);
const one = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1] ?? '';
const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Bytes currently stored under the app's prefixes (latest versions only). */
export async function bucketUsage(s: R2Settings, fetcher: typeof fetch = fetch) {
  let bytes = 0, objects = 0;
  for (const prefix of PREFIXES) {
    let token = '';
    for (let page = 0; page < 200; page++) {
      const { text } = await s3Request(s, 'GET', '', { 'list-type': '2', prefix, 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) }, {}, fetcher);
      for (const item of tag(text, 'Contents')) { bytes += Number(one(item, 'Size')) || 0; objects++; }
      token = one(text, 'IsTruncated') === 'true' ? unescape(one(text, 'NextContinuationToken')) : '';
      if (!token) break;
    }
  }
  return { bytes, objects };
}

/** B2 only: deletes hidden files and old versions, which are still billed. Returns bytes freed. */
export async function purgeOldVersions(s: R2Settings, fetcher: typeof fetch = fetch) {
  if (s.provider !== 'b2') return 0;
  let freed = 0;
  for (const prefix of PREFIXES) {
    let keyMarker = '', versionMarker = '';
    for (let page = 0; page < 200; page++) {
      const { text } = await s3Request(s, 'GET', '', { versions: '', prefix, 'max-keys': '1000', ...(keyMarker ? { 'key-marker': keyMarker } : {}), ...(versionMarker ? { 'version-id-marker': versionMarker } : {}) }, {}, fetcher);
      const doomed = [
        ...tag(text, 'Version').filter(v => one(v, 'IsLatest') !== 'true').map(v => ({ key: unescape(one(v, 'Key')), id: one(v, 'VersionId'), size: Number(one(v, 'Size')) || 0 })),
        ...tag(text, 'DeleteMarker').map(v => ({ key: unescape(one(v, 'Key')), id: one(v, 'VersionId'), size: 0 })),
      ];
      for (const v of doomed) { if (v.id) { await s3Request(s, 'DELETE', v.key, { versionId: v.id }, {}, fetcher).catch(() => undefined); freed += v.size; } }
      if (one(text, 'IsTruncated') !== 'true') break;
      keyMarker = unescape(one(text, 'NextKeyMarker')); versionMarker = one(text, 'NextVersionIdMarker');
    }
  }
  return freed;
}

/** Aborts multipart uploads left unfinished for more than a day (their parts are billed). */
export async function abortStaleUploads(s: R2Settings, fetcher: typeof fetch = fetch, now = Date.now()) {
  let aborted = 0;
  for (const prefix of PREFIXES) {
    const { text } = await s3Request(s, 'GET', '', { uploads: '', prefix }, {}, fetcher);
    for (const u of tag(text, 'Upload')) {
      const started = Date.parse(one(u, 'Initiated'));
      if (Number.isFinite(started) && now - started > 86400000) {
        await s3Request(s, 'DELETE', unescape(one(u, 'Key')), { uploadId: one(u, 'UploadId') }, {}, fetcher).catch(() => undefined);
        aborted++;
      }
    }
  }
  return aborted;
}

/** Removes one object completely (every version on B2). */
export async function deleteObjectCompletely(s: R2Settings, key: string, fetcher: typeof fetch = fetch) {
  if (s.provider === 'b2') {
    const { text } = await s3Request(s, 'GET', '', { versions: '', prefix: key, 'max-keys': '100' }, {}, fetcher);
    const ids = [...tag(text, 'Version'), ...tag(text, 'DeleteMarker')].filter(v => unescape(one(v, 'Key')) === key).map(v => one(v, 'VersionId')).filter(Boolean);
    for (const id of ids) await s3Request(s, 'DELETE', key, { versionId: id }, {}, fetcher);
    if (ids.length) return;
  }
  await s3Request(s, 'DELETE', key, {}, {}, fetcher);
}

/** Videos and thumbnails that may be deleted, oldest first: nothing queued, sending or in a draft uses them. */
async function candidates(db: any, uid: string | null, bucket: string) {
  // uid null = shared bucket: every user's files are considered (and every user's drafts protected).
  const scoped = (table: string, cols: string) => { const q = db.from(table).select(cols); return uid ? q.eq('owner_uid', uid) : q; };
  const [assets, images, posts, deliveries] = await Promise.all([
    scoped('social_assets', '*'), scoped('social_images', '*'), scoped('social_posts', '*'), scoped('social_deliveries', 'post_id,status'),
  ]);
  if (assets.error || posts.error || deliveries.error) throw new Error('Could not read the library for clean-up.');
  const active = new Set((deliveries.data || []).filter((d: any) => d.status === 'queued' || d.status === 'processing').map((d: any) => d.post_id));
  const keep = (posts.data || []).filter((p: any) => p.state === 'draft' || active.has(p.id));
  const keptAssets = new Set(keep.map((p: any) => p.asset_id).filter(Boolean));
  const keptImages = new Set(keep.flatMap((p: any) => [p.thumbnail_id, ...Object.values(p.variants || {}).map((v: any) => v?.thumbnail_id)]).filter(Boolean));
  const videos = (assets.data || []).filter((a: any) => a.storage_backend === 'r2' && a.storage_bucket === bucket && a.status === 'ready' && !keptAssets.has(a.id))
    .map((a: any) => ({ kind: 'video' as const, id: a.id, owner: a.owner_uid as string, name: a.name, keys: [r2Key(a.storage_path)], size: Number(a.size) || 0, created: a.created_at || '' }));
  const thumbs = (images.error ? [] : images.data || []).filter((i: any) => i.storage_backend === 'r2' && i.storage_bucket === bucket && i.status !== 'expired' && !keptImages.has(i.id))
    .map((i: any) => ({ kind: 'image' as const, id: i.id, owner: i.owner_uid as string, name: i.name, keys: [r2Key(i.storage_path), ...(i.small_path ? [r2Key(i.small_path)] : [])], size: Number(i.size) || 0, created: i.created_at || '' }));
  return [...videos, ...thumbs].sort((a, b) => a.created.localeCompare(b.created));
}

export interface CleanupReport { usedBytes: number; limitBytes: number; cleanupAtBytes: number; freedHiddenBytes: number; abortedUploads: number; deleted: { kind: 'video' | 'image'; name: string; size: number }[]; stillOver: boolean; checkedAt: string }

/**
 * Frees billed-but-hidden space, then (if usage ≥ the clean-up point) deletes the oldest unused
 * files until usage is 1 GB below that point. `force` cleans even below the point (manual button).
 */
let sharedReport: CleanupReport | null = null;
export const lastSharedCleanup = () => sharedReport;
export async function enforceStorageQuota(db: any, uid: string | null, opts: { fetcher?: typeof fetch; force?: boolean; settings?: R2Settings } = {}): Promise<CleanupReport | null> {
  const fetcher = opts.fetcher || fetch;
  const settings = (opts.settings ?? (uid ? await loadR2Settings(db, uid).catch(() => undefined) : sharedStorageSettings())) as (R2Settings & { quota?: QuotaSettings; lastCleanup?: CleanupReport }) | undefined;
  if (!settings?.verifiedAt) return null;
  const scope = settings.shared ? null : uid;
  const quota = quotaOf(settings);
  const freedHiddenBytes = await purgeOldVersions(settings, fetcher).catch(() => 0);
  const abortedUploads = await abortStaleUploads(settings, fetcher).catch(() => 0);
  let { bytes: used } = await bucketUsage(settings, fetcher);
  const cleanupAt = quota.cleanupAtGb * GB, target = Math.max(0, cleanupAt - GB);
  const deleted: CleanupReport['deleted'] = [];
  if (quota.enabled && (used >= cleanupAt || opts.force)) {
    for (const item of await candidates(db, scope, settings.bucket)) {
      if (used <= (opts.force && used < cleanupAt ? used : target)) break;
      for (const key of item.keys) await deleteObjectCompletely(settings, key, fetcher);
      await db.from(item.kind === 'video' ? 'social_assets' : 'social_images').update({ status: 'expired' }).eq('id', item.id).eq('owner_uid', item.owner);
      used -= item.size; deleted.push({ kind: item.kind, name: item.name, size: item.size });
    }
    if (deleted.length) used = (await bucketUsage(settings, fetcher)).bytes;
  }
  const report: CleanupReport = { usedBytes: used, limitBytes: quota.limitGb * GB, cleanupAtBytes: cleanupAt, freedHiddenBytes, abortedUploads, deleted, stillOver: used >= cleanupAt, checkedAt: new Date().toISOString() };
  // Shared keys are never written into a user's saved settings; the shared report stays in memory.
  if (settings.shared) sharedReport = report;
  else if (uid) await saveR2Settings(db, uid, { ...settings, lastCleanup: report } as R2Settings).catch(() => undefined);
  return report;
}

/** Background pass: the shared bucket once, plus every user's own bucket (called from the server timer). */
export async function runStorageCleanup(db: any) {
  const shared = sharedStorageSettings();
  if (shared) await enforceStorageQuota(db, null, { settings: shared }).catch(() => undefined);
  const configs = await db.from('social_r2_configs').select('owner_uid');
  if (configs.error) return;
  for (const row of configs.data || []) {
    const own = await loadOwnR2Settings(db, row.owner_uid).catch(() => undefined);
    if (own?.verifiedAt && own.bucket !== shared?.bucket) await enforceStorageQuota(db, row.owner_uid, { settings: own }).catch(() => undefined);
  }
}
