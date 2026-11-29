import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalSocialStore } from '../backend/socialLocalStore';
import { saveR2Settings, type R2Settings } from '../backend/socialR2';
import { abortStaleUploads, bucketUsage, enforceStorageQuota, purgeOldVersions, quotaOf, validateQuota } from '../backend/socialStorageQuota';
import { emptySocialDraft } from '../services/socialMedia';

process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
const GB = 1024 ** 3;
const b2: R2Settings = { provider: 'b2', accountId: '', jurisdiction: '', region: 'us-east-005', bucket: 'videos', accessKeyId: '005a1b2c3d4e5f60000000001', secret: 'K005abcdefghijklmnopqrstuvwxyz1', verifiedAt: '2026-01-01T00:00:00Z', corsReady: true };

/** A tiny in-memory S3 bucket: current objects, hidden old versions and unfinished uploads. */
function fakeBucket(objects: Record<string, number>, hidden: { key: string; size: number }[] = [], uploads: { key: string; id: string; initiated: string }[] = []) {
  const deletes: string[] = [];
  const fetcher = (async (req: Request) => {
    const url = new URL(req.url), q = url.searchParams, key = decodeURIComponent(url.pathname.replace(/^\/videos\/?/, ''));
    if (req.method === 'GET' && q.get('list-type') === '2') {
      const items = Object.entries(objects).filter(([k]) => k.startsWith(q.get('prefix') || ''));
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${items.map(([k, s]) => `<Contents><Key>${k}</Key><Size>${s}</Size></Contents>`).join('')}</ListBucketResult>`);
    }
    if (req.method === 'GET' && q.has('versions')) {
      const p = q.get('prefix') || '';
      const current = Object.entries(objects).filter(([k]) => k.startsWith(p)).map(([k, s]) => `<Version><Key>${k}</Key><VersionId>v-${k}</VersionId><IsLatest>true</IsLatest><Size>${s}</Size></Version>`);
      const old = hidden.filter(h => h.key.startsWith(p)).map((h, i) => `<Version><Key>${h.key}</Key><VersionId>old-${i}</VersionId><IsLatest>false</IsLatest><Size>${h.size}</Size></Version><DeleteMarker><Key>${h.key}</Key><VersionId>dm-${i}</VersionId><IsLatest>true</IsLatest></DeleteMarker>`);
      return new Response(`<ListVersionsResult><IsTruncated>false</IsTruncated>${current.join('')}${old.join('')}</ListVersionsResult>`);
    }
    if (req.method === 'GET' && q.has('uploads')) return new Response(`<ListMultipartUploadsResult>${uploads.filter(u => u.key.startsWith(q.get('prefix') || '')).map(u => `<Upload><Key>${u.key}</Key><UploadId>${u.id}</UploadId><Initiated>${u.initiated}</Initiated></Upload>`).join('')}</ListMultipartUploadsResult>`);
    if (req.method === 'DELETE') {
      deletes.push(`${key}${q.get('versionId') ? `@${q.get('versionId')}` : ''}${q.get('uploadId') ? `#${q.get('uploadId')}` : ''}`);
      if (q.get('versionId') === `v-${key}`) delete objects[key];
      return new Response(null, { status: 204 });
    }
    return new Response('<Error/>', { status: 400 });
  }) as unknown as typeof fetch;
  return { fetcher, deletes, objects };
}

test('clean-up settings default to a 10 GB plan cleaned at 9 GB and are validated', () => {
  assert.deepEqual(quotaOf(b2), { limitGb: 10, cleanupAtGb: 9, enabled: true });
  assert.deepEqual(validateQuota({ limitGb: 10, cleanupAtGb: 8.5, enabled: false }), { limitGb: 10, cleanupAtGb: 8.5, enabled: false });
  assert.throws(() => validateQuota({ limitGb: 10, cleanupAtGb: 11 }), /not above the storage limit/);
  assert.throws(() => validateQuota({ limitGb: 0, cleanupAtGb: 0.5 }), /between 1 and 10,000/);
});

test('usage counts the app files; hidden B2 versions and day-old unfinished uploads are removed', async () => {
  const bucket = fakeBucket({ 'textextract/a/1.mp4': 3 * GB, 'textextract/a/thumbs/t.jpg': 1000 }, [{ key: 'textextract/a/old.mp4', size: 2 * GB }],
    [{ key: 'textextract/a/stuck.mp4', id: 'U1', initiated: '2026-01-01T00:00:00Z' }, { key: 'textextract/a/now.mp4', id: 'U2', initiated: new Date().toISOString() }]);
  assert.deepEqual(await bucketUsage(b2, bucket.fetcher), { bytes: 3 * GB + 1000, objects: 2 });
  assert.equal(await purgeOldVersions(b2, bucket.fetcher), 2 * GB);
  assert.deepEqual(bucket.deletes.sort(), ['textextract/a/old.mp4@dm-0', 'textextract/a/old.mp4@old-0']);
  assert.equal(await abortStaleUploads(b2, bucket.fetcher), 1);
  assert.ok(bucket.deletes.includes('textextract/a/stuck.mp4#U1') && !bucket.deletes.some(d => d.includes('U2')));
  assert.equal(await purgeOldVersions({ ...b2, provider: 'r2' }, bucket.fetcher), 0, 'R2 has no versions to purge');
});

test('shared storage from the environment serves every user, hides its keys, and cleans up across all users', async () => {
  const { sharedStorageSettings, loadR2Settings, publicR2Settings, r2SettingsFor } = await import('../backend/socialR2');
  const env = { SOCIAL_STORAGE_PROVIDER: 'b2', SOCIAL_STORAGE_ENDPOINT: 's3.us-east-005.backblazeb2.com', SOCIAL_STORAGE_BUCKET: 'shared-videos', SOCIAL_STORAGE_KEY_ID: b2.accessKeyId, SOCIAL_STORAGE_SECRET: b2.secret, SOCIAL_STORAGE_CLEANUP_AT_GB: '9' };
  Object.assign(process.env, env);
  const db = new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-shared-')));
  try {
    const shared = sharedStorageSettings()!;
    assert.equal(shared.shared, true); assert.equal(shared.bucket, 'shared-videos');
    assert.equal((await loadR2Settings(db, 'anyone'))!.bucket, 'shared-videos', 'users without settings use the shared bucket');
    assert.equal(publicR2Settings(shared).accessKeyId, '', 'the key id is not sent to browsers');
    assert.equal((await r2SettingsFor(db, 'bob', 'shared-videos')).shared, true);
    // Two users' videos in the shared bucket: clean-up looks at everyone, oldest first, and keeps bob's draft.
    const add = async (owner: string, name: string, size: number, created: string) => (await db.from('social_assets').insert({ owner_uid: owner, name, size, storage_path: `${owner}/${name}`, storage_backend: 'r2', storage_bucket: 'shared-videos', status: 'ready', created_at: created }).select('*').single()).data;
    const a1 = await add('alice', 'a-old.mp4', 3 * GB, '2026-01-01'), b1 = await add('bob', 'b-draft.mp4', 3 * GB, '2026-01-02'), b2v = await add('bob', 'b-old.mp4', 3 * GB, '2026-01-03'), a2 = await add('alice', 'a-new.mp4', 3 * GB, '2026-01-04');
    await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'bob', title: 'D', asset_id: b1.id, account_ids: [] });
    const bucket = fakeBucket(Object.fromEntries([a1, b1, b2v, a2].map(a => [`textextract/${a.storage_path}`, a.size])));
    const shareFetch = ((req: Request) => bucket.fetcher(new Request(req.url.replace('/shared-videos', '/videos'), req))) as typeof fetch;
    const report = (await enforceStorageQuota(db, null, { fetcher: shareFetch, settings: shared }))!;
    assert.deepEqual(report.deleted.map(d => d.name), ['a-old.mp4', 'b-old.mp4']);
    const rows = Object.fromEntries((await db.from('social_assets').select('*')).data.map((a: any) => [a.name, a.status]));
    assert.deepEqual(rows, { 'a-old.mp4': 'expired', 'b-draft.mp4': 'ready', 'b-old.mp4': 'expired', 'a-new.mp4': 'ready' });
    assert.equal((await db.from('social_r2_configs').select('*')).data.length, 0, 'shared keys are never saved into a user record');
  } finally {
    db.close();
    for (const k of Object.keys(env)) delete process.env[k];
  }
});

test('at 9 GB the oldest unused videos are deleted down to 8 GB; drafts and scheduled posts are kept', async () => {
  const db = new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-quota-')));
  try {
    await saveR2Settings(db, 'alice', b2);
    const video = async (name: string, size: number, created: string) => (await db.from('social_assets').insert({ owner_uid: 'alice', name, size, storage_path: `alice/${name}`, storage_backend: 'r2', storage_bucket: 'videos', status: 'ready', created_at: created }).select('*').single()).data;
    const oldest = await video('oldest.mp4', 2 * GB, '2026-01-01');
    const inDraft = await video('draft.mp4', 2 * GB, '2026-01-02');
    const older = await video('older.mp4', 2 * GB, '2026-01-03');
    const newest = await video('newest.mp4', 5.5 * GB, '2026-01-04');
    await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'Draft', asset_id: inDraft.id, account_ids: [] });
    const objects = Object.fromEntries([oldest, inDraft, older, newest].map(a => [`textextract/${a.storage_path}`, a.size]));
    const bucket = fakeBucket(objects);
    const report = (await enforceStorageQuota(db, 'alice', { fetcher: bucket.fetcher }))!;
    assert.deepEqual(report.deleted.map(d => d.name), ['oldest.mp4', 'older.mp4'], 'oldest first, the draft video is skipped, stops once under 8 GB');
    assert.equal(report.usedBytes, 7.5 * GB);
    assert.equal(report.stillOver, false);
    const statuses = Object.fromEntries((await db.from('social_assets').select('*')).data.map((a: any) => [a.name, a.status]));
    assert.deepEqual(statuses, { 'oldest.mp4': 'expired', 'draft.mp4': 'ready', 'older.mp4': 'expired', 'newest.mp4': 'ready' });
    // Below the clean-up point nothing is touched.
    const calm = fakeBucket({ 'textextract/alice/x.mp4': 4 * GB });
    assert.equal((await enforceStorageQuota(db, 'alice', { fetcher: calm.fetcher }))!.deleted.length, 0);
    assert.ok(!calm.deletes.length);
  } finally { db.close(); }
});
