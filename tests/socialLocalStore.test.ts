import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalSocialStore } from '../backend/socialLocalStore';
import { emptySocialDraft } from '../services/socialMedia';
import { encryptSocialToken } from '../backend/socialCrypto';
import { runSocialWorker } from '../backend/socialWorker';
import { telegramCall } from '../backend/socialTelegram';

process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
async function fixture(fn: (db: LocalSocialStore, root: string) => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'social-store-test-'));
  const db = new LocalSocialStore(root);
  try { await fn(db, root); }
  finally { db.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
async function account(db: LocalSocialStore, owner = 'alice', channel = '-1001234') {
  const result = await db.from('social_accounts').insert({ owner_uid: owner, platform: 'telegram', name: 'Education', external_id: channel, username: 'test_channel', token_enc: encryptSocialToken('test-token', owner) }).select('*').single();
  assert.equal(result.error, null); return result.data;
}
test('local workspace persists across connections and isolates owners and account metadata', async () => fixture(async (db, root) => {
  const a = await account(db);
  const second = new LocalSocialStore(root);
  try {
    const found = await second.from('social_accounts').select('id,name').eq('owner_uid', 'alice');
    assert.equal(found.data[0].id, a.id); assert.equal(found.data[0].token_enc, undefined);
    assert.deepEqual((await second.from('social_accounts').select('*').eq('owner_uid', 'bob')).data, []);
    const duplicate = await second.from('social_accounts').insert({ ...a, id: crypto.randomUUID() }).select('*').single();
    assert.ok(duplicate.error);
    const reconnected = await second.from('social_accounts').upsert({ owner_uid: 'alice', platform: 'telegram', external_id: a.external_id, name: 'Updated' }, { onConflict: 'owner_uid,platform,external_id' }).select('*').single();
    assert.equal(reconnected.data.id, a.id); assert.equal(reconnected.data.name, 'Updated');
  } finally { second.close(); }
}));
test('local draft cannot reference another owner’s folder or asset', async () => fixture(async db => {
  const f = await db.from('social_folders').insert({ owner_uid: 'bob', name: 'Private', account_ids: [] }).select('*').single();
  const denied = await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', folder_id: f.data.id }).select('*').single();
  assert.ok(denied.error);
}));
test('local submission is atomic and idempotent; overlapping connections claim a delivery once', async () => fixture(async (db, root) => {
  const a = await account(db);
  const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'Lesson', caption: 'Study today', account_ids: [a.id] }).select('*').single()).data;
  assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
  assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
  assert.equal((await db.from('social_deliveries').select('*')).data.length, 1);
  const second = new LocalSocialStore(root);
  try {
    const claims = await Promise.all([db.rpc('social_claim'), second.rpc('social_claim')]);
    assert.equal(claims.reduce((n, c) => n + c.data.length, 0), 1);
    const delivery = claims.flatMap(c => c.data)[0];
    await db.from('social_deliveries').update({ claimed_at: '2020-01-01T00:00:00Z' }).eq('id', delivery.id);
    assert.equal((await second.rpc('social_claim')).data.length, 0);
    assert.equal((await db.from('social_deliveries').select('*').single()).data.status, 'uncertain');
    const immutable = await db.from('social_posts').update({ caption: 'changed' }).eq('id', post.id).eq('state', 'draft').select('*').single();
    assert.ok(immutable.error);
  } finally { second.close(); }
}));
test('local private upload links expire, separate read/upload permissions and never allow overwrite', async () => fixture(async db => {
  const content = Buffer.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const asset = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'lesson.mp4', storage_path: 'alice/lesson.mp4', size: content.length }).select('*').single()).data;
  const token = db.signMedia(asset.storage_path, 'upload', 60);
  assert.equal(db.verifyMedia(token, 'upload'), asset.storage_path);
  assert.equal(db.verifyMedia(token, 'read'), null);
  assert.equal(db.verifyMedia(token + 'tamper', 'upload'), null);
  assert.equal(db.verifyMedia(db.signMedia(asset.storage_path, 'upload', -1), 'upload'), null);
  db.writeMedia(asset.storage_path, content);
  assert.throws(() => db.writeMedia(asset.storage_path, content));
  assert.deepEqual(db.readMedia(asset.storage_path), content);
  assert.equal((await db.storage.from('social-media').info(asset.storage_path)).data?.size, content.length);
}));
test('worker uploads a local video as multipart; localhost URLs never go to Telegram', async () => fixture(async db => {
  const a = await account(db), content = Buffer.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const asset = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'lesson.mp4', storage_path: 'alice/local.mp4', size: content.length }).select('*').single()).data;
  db.writeMedia(asset.storage_path, content); await db.from('social_assets').update({ status: 'ready' }).eq('id', asset.id);
  const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'Lesson', caption: 'Hindi caption', asset_id: asset.id, account_ids: [a.id] }).select('*').single()).data;
  await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id });
  const result = await runSocialWorker(db, async (_token, method, body: any) => {
    assert.equal(method, 'sendVideo'); assert.ok(body instanceof FormData); assert.equal(body.get('caption'), 'Hindi caption');
    assert.ok(body.get('video') instanceof Blob); assert.deepEqual(Buffer.from(await (body.get('video') as Blob).arrayBuffer()), content);
    return { message_id: 9 };
  }, (async () => ({ status: 'active' })) as any);
  assert.equal(result.status, 'published');
}));
test('Telegram multipart transport preserves browser-generated boundaries', async () => {
  const body = new FormData(); body.set('chat_id', '-1001234'); body.set('video', new Blob(['test']), 'test.mp4');
  await telegramCall('fake-token', 'sendVideo', body, (async (_url, init) => {
    assert.equal(init?.headers, undefined); assert.equal(init?.body, body); return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  }) as typeof fetch);
});

test('queued edits update existing deliveries atomically and reject foreign owners, invalid times and started posts', async () => fixture(async db => {
  const a = await account(db);
  const b = await account(db, 'alice', '-1005678');
  const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'Before', caption: 'Before', account_ids: [a.id, b.id] }).select('*').single()).data;
  await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id });
  const args = { p_owner: 'alice', p_id: post.id, p_title: 'After', p_caption: 'New caption', p_asset_id: null, p_scheduled_at: '2030-01-01T12:00:00Z' };
  assert.ok((await db.rpc('social_edit_queued', { ...args, p_owner: 'bob' })).error);
  assert.ok((await db.rpc('social_edit_queued', { ...args, p_scheduled_at: '2020-01-01T12:00:00Z' })).error);
  assert.equal((await db.from('social_posts').select('*').single()).data.caption, 'Before');
  assert.equal((await db.rpc('social_edit_queued', args)).error, null);
  const rows = (await db.from('social_deliveries').select('*')).data;
  assert.equal(rows.length, 2);
  assert.ok(rows.every((d: any) => d.scheduled_at === args.p_scheduled_at));
  assert.equal((await db.from('social_posts').select('*').single()).data.caption, 'New caption');
  const replacement = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'replacement.mp4', storage_path: 'alice/replacement.mp4', size: 16, status: 'ready' }).select('*').single()).data;
  assert.equal((await db.rpc('social_edit_queued', { ...args, p_asset_id: replacement.id })).error, null);
  assert.equal((await db.from('social_posts').select('*').single()).data.asset_id, replacement.id);
  assert.ok((await db.rpc('social_edit_queued', { ...args, p_asset_id: crypto.randomUUID() })).error);

  for (const status of ['processing', 'published', 'cancelled', 'failed', 'uncertain']) {
    await db.from('social_deliveries').update({ status }).eq('id', rows[0].id);
    assert.ok((await db.rpc('social_edit_queued', { ...args, p_caption: 'Forbidden' })).error);
    assert.equal((await db.from('social_posts').select('*').single()).data.caption, 'New caption');
  }
}));


test('audience selection persists and queued edits can change Yes to No', async () => fixture(async (db, root) => {
  const a = await account(db);
  const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'Lesson', caption: 'Study', account_ids: [a.id], youtube_made_for_kids: true }).select('*').single()).data;
  const second = new LocalSocialStore(root);
  try { assert.equal((await second.from('social_posts').select('*').eq('id', post.id).single()).data.youtube_made_for_kids, true); }
  finally { second.close(); }
  assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
  const edit = await db.rpc('social_edit_queued', { p_owner: 'alice', p_id: post.id, p_title: 'Lesson', p_caption: 'Study', p_asset_id: null, p_scheduled_at: '2030-01-01T12:00:00Z', p_youtube_made_for_kids: false });
  assert.equal(edit.error, null);
  assert.equal((await db.from('social_posts').select('*').eq('id', post.id).single()).data.youtube_made_for_kids, false);
}));


test('YouTube keyword tags survive save, reload and queued edits including explicit removal', async () => fixture(async (db, root) => {
  const a = await account(db);
  const tags = ['Hindi lesson', 'study tips'];
  const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'Lesson', caption: 'Study', account_ids: [a.id], youtube_tags: tags }).select('*').single()).data;
  const second = new LocalSocialStore(root);
  try { assert.deepEqual((await second.from('social_posts').select('*').eq('id', post.id).single()).data.youtube_tags, tags); }
  finally { second.close(); }
  assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
  const args = { p_owner: 'alice', p_id: post.id, p_title: 'Lesson', p_caption: 'Study', p_asset_id: null, p_scheduled_at: '2030-01-01T12:00:00Z' };
  assert.equal((await db.rpc('social_edit_queued', args)).error, null);
  assert.deepEqual((await db.from('social_posts').select('*').eq('id', post.id).single()).data.youtube_tags, tags);
  assert.equal((await db.rpc('social_edit_queued', { ...args, p_youtube_tags: ['new keyword'] })).error, null);
  assert.deepEqual((await db.from('social_posts').select('*').eq('id', post.id).single()).data.youtube_tags, ['new keyword']);
  assert.equal((await db.rpc('social_edit_queued', { ...args, p_youtube_tags: [] })).error, null);
  assert.deepEqual((await db.from('social_posts').select('*').eq('id', post.id).single()).data.youtube_tags, []);
}));
