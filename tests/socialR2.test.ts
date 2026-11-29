import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
import { LocalSocialStore } from '../backend/socialLocalStore';
import { decryptSocialToken } from '../backend/socialCrypto';
import { applyR2Cors, headR2, presignR2, r2Key, R2Failure, saveR2Settings, validateR2Settings, verifyR2, type R2Settings } from '../backend/socialR2';
import { registerR2Routes } from '../backend/socialR2Routes';
import { runSocialWorker } from '../backend/socialWorker';
import { emptySocialDraft } from '../services/socialMedia';

process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
const ACCOUNT = 'a'.repeat(32), KEY_ID = 'K'.repeat(32), SECRET = 's'.repeat(64);
const settings: R2Settings = { accountId: ACCOUNT, jurisdiction: '', bucket: 'videos', accessKeyId: KEY_ID, secret: SECRET };

test('R2 settings accept the Account ID or the dashboard S3 URL, and keep a saved secret only for the same key', () => {
  assert.deepEqual(validateR2Settings({ accountId: `https://${ACCOUNT}.eu.r2.cloudflarestorage.com/my-bucket`, accessKeyId: KEY_ID, secret: SECRET }),
    { provider: 'r2', accountId: ACCOUNT, jurisdiction: 'eu', bucket: 'my-bucket', accessKeyId: KEY_ID, secret: SECRET });
  assert.equal(validateR2Settings({ accountId: ACCOUNT, bucket: 'videos', accessKeyId: KEY_ID, secret: '' }, settings).secret, SECRET);
  assert.throws(() => validateR2Settings({ accountId: ACCOUNT, bucket: 'videos', accessKeyId: 'X'.repeat(32), secret: '' }, settings), /Secret Access Key/);
  assert.throws(() => validateR2Settings({ accountId: 'not-an-id', bucket: 'videos', accessKeyId: KEY_ID, secret: SECRET }), R2Failure);
  assert.throws(() => validateR2Settings({ accountId: ACCOUNT, bucket: 'Bad_Bucket', accessKeyId: KEY_ID, secret: SECRET }), /bucket name/);
});

test('presigned links are time-limited, point at the bucket, and never contain the secret', async () => {
  const url = new URL(await presignR2(settings, 'PUT', r2Key('alice/clip.mp4'), 3600));
  assert.equal(url.hostname, `${ACCOUNT}.r2.cloudflarestorage.com`);
  assert.equal(url.pathname, '/videos/textextract/alice/clip.mp4');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '3600');
  assert.ok(url.searchParams.get('X-Amz-Signature'));
  assert.doesNotMatch(url.href, new RegExp(SECRET));
});

test('verification writes, reads back and deletes a test object; rejected keys explain the token permission', async () => {
  const calls: string[] = [];
  let stored = '';
  const fetcher = (async (req: Request) => {
    calls.push(req.method);
    if (req.method === 'PUT') { stored = await req.text(); return new Response(null, { status: 200 }); }
    if (req.method === 'GET') return new Response(stored, { status: 200 });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  await verifyR2(settings, fetcher);
  assert.deepEqual(calls, ['PUT', 'GET', 'DELETE']);
  await assert.rejects(verifyR2(settings, (async () => new Response('<Error/>', { status: 403 })) as typeof fetch), /Object Read & Write/);
  assert.deepEqual(await headR2(settings, 'k', (async () => new Response(null, { status: 200, headers: { 'content-length': '42', 'content-type': 'video/mp4' } })) as typeof fetch), { size: 42, contentType: 'video/mp4' });
  assert.equal(await headR2(settings, 'k', (async () => new Response(null, { status: 404 })) as typeof fetch), null);
});

test('R2 routes save encrypted settings, never return the secret, and switch on uploads only after the browser test', async () => {
  const db = new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-r2-test-')));
  const app = express(); app.use(express.json());
  let uploaded = false;
  registerR2Routes(app, [(req, res, next) => { res.locals.user = { uid: 'alice' }; next(); }], db, async () => undefined, async () => false, async () => uploaded ? { size: 19, contentType: 'text/plain' } : null);
  const server = createServer(app); await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/social/storage/r2`;
  const send = (url: string, method: string, body?: object) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  try {
    const saved = await send(base, 'PUT', { accountId: ACCOUNT, bucket: 'videos', accessKeyId: KEY_ID, secret: SECRET, origin: 'http://localhost:3001' });
    const body = await saved.json();
    assert.equal(saved.status, 200); assert.equal(body.connected, true); assert.equal(body.corsReady, false); assert.equal(body.corsAuto, false);
    assert.deepEqual(body.corsRules[0].AllowedOrigins, ['http://localhost:3001']);
    assert.doesNotMatch(JSON.stringify(body), new RegExp(SECRET));
    const row = (await db.from('social_r2_configs').select('*').eq('owner_uid', 'alice').single()).data;
    assert.equal(JSON.parse(decryptSocialToken(row.payload_enc, 'alice')).secret, SECRET);

    const { key, url } = await (await send(`${base}/browser-test`, 'POST')).json();
    assert.match(key, /^_textextract-check\//); assert.match(url, /X-Amz-Signature/);
    assert.equal((await send(`${base}/browser-test/complete`, 'POST', { key })).status, 400);
    uploaded = true;
    assert.equal((await send(`${base}/browser-test/complete`, 'POST', { key: '../escape' })).status, 400);
    const done = await (await send(`${base}/browser-test/complete`, 'POST', { key })).json();
    assert.equal(done.corsReady, true);
    assert.equal((await (await fetch(`${base}?origin=http://localhost:3001`)).json()).secretSaved, true);
    assert.equal((await send(base, 'DELETE')).status, 200);
    assert.equal((await (await fetch(`${base}?origin=http://localhost:3001`)).json()).connected, false);
  } finally { server.close(); db.close(); }
});

const b2: R2Settings = { provider: 'b2', accountId: '', jurisdiction: '', region: 'us-west-004', bucket: 'tx-videos', accessKeyId: '004a1b2c3d4e5f60000000001', secret: 'K004abcdefghijklmnopqrstuvwxyz1' };

test('Backblaze B2 settings use the bucket S3 endpoint and accept B2 key formats', () => {
  assert.deepEqual(validateR2Settings({ provider: 'b2', endpoint: 'https://s3.us-west-004.backblazeb2.com', bucket: 'tx-videos', accessKeyId: b2.accessKeyId, secret: b2.secret }), b2);
  assert.throws(() => validateR2Settings({ provider: 'b2', endpoint: 's3.us-east-005.backblazeb2.com', bucket: 'tx-videos', accessKeyId: '3604e57be61d', secret: b2.secret }), /Master Application Key/);
  assert.throws(() => validateR2Settings({ provider: 'b2', endpoint: 'evil.example.com', bucket: 'tx-videos', accessKeyId: b2.accessKeyId, secret: b2.secret }), /S3 Endpoint/);
  assert.throws(() => validateR2Settings({ provider: 'b2', endpoint: 's3.us-west-004.backblazeb2.com', bucket: 'tx-videos', accessKeyId: b2.accessKeyId, secret: '' }, settings), /applicationKey/);
});

test('B2 presigned links use the regional endpoint and region in the signature scope', async () => {
  const url = new URL(await presignR2(b2, 'GET', r2Key('alice/clip.mp4'), 900));
  assert.equal(url.hostname, 's3.us-west-004.backblazeb2.com');
  assert.equal(url.pathname, '/tx-videos/textextract/alice/clip.mp4');
  assert.match(url.searchParams.get('X-Amz-Credential') || '', /\/us-west-004\/s3\/aws4_request$/);
  assert.doesNotMatch(url.href, new RegExp(b2.secret));
});

test('B2 CORS is set through the native API, keeping other rules and replacing only ours', async () => {
  const calls: { url: string; body?: any }[] = [];
  const fetcher = (async (url: any, init: any) => {
    const u = String(url); calls.push({ url: u, body: init?.body ? JSON.parse(init.body) : undefined });
    if (u.endsWith('b2_authorize_account')) return new Response(JSON.stringify({ accountId: 'acc1', authorizationToken: 'TOKEN', apiInfo: { storageApi: { apiUrl: 'https://api004.backblazeb2.com' } } }));
    if (u.endsWith('b2_list_buckets')) return new Response(JSON.stringify({ buckets: [{ bucketId: 'bkt1', corsRules: [{ corsRuleName: 'other' }, { corsRuleName: 'textextract-uploads', allowedOrigins: ['http://old'] }] }] }));
    return new Response('{}');
  }) as typeof fetch;
  assert.equal(await applyR2Cors(b2, 'http://localhost:3001', fetcher), true);
  const update = calls.find(c => c.url.endsWith('b2_update_bucket'))!;
  assert.deepEqual(update.body.corsRules.map((r: any) => r.corsRuleName), ['other', 'textextract-uploads']);
  assert.deepEqual(update.body.corsRules[1].allowedOrigins, ['http://localhost:3001']);
  assert.deepEqual(update.body.corsRules[1].allowedOperations, ['s3_put', 's3_get', 's3_head']);
  // A key without bucket-settings permission just falls back to the server relay.
  assert.equal(await applyR2Cors(b2, 'http://localhost:3001', (async (url: any) => String(url).endsWith('b2_authorize_account') ? fetcher(url) : new Response('{}', { status: 401 })) as typeof fetch), false);
});

test('worker reads R2 videos through a signed link and still publishes from bytes', async () => {
  const db = new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-r2-worker-')));
  try {
    await saveR2Settings(db, 'alice', { ...settings, verifiedAt: new Date().toISOString(), corsReady: true });
    const { encryptSocialToken } = await import('../backend/socialCrypto');
    const account = (await db.from('social_accounts').insert({ owner_uid: 'alice', platform: 'telegram', external_id: '-1001', name: 'TG', token_enc: encryptSocialToken('1:'.padEnd(30, 'a'), 'alice') }).select('*').single()).data;
    const asset = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'clip.mp4', size: 12, storage_path: 'alice/clip.mp4', storage_backend: 'r2', storage_bucket: 'videos', status: 'ready' }).select('*').single()).data;
    const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), title: 'T', caption: 'Hi', asset_id: asset.id, account_ids: [account.id], owner_uid: 'alice' }).select('*').single()).data;
    assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
    let fetched = '', sentVideo = false;
    const result = await runSocialWorker(db, (async (_t: string, method: string, body: any) => { sentVideo = method === 'sendVideo' && body instanceof FormData; return { message_id: 5 }; }) as any,
      async () => ({ status: 'approved' } as any), undefined, undefined, (async (url: any) => { fetched = String(url); return new Response(Buffer.from('0000ftypdata')); }) as typeof fetch);
    assert.equal(result.status, 'published');
    assert.match(fetched, /\/videos\/textextract\/alice\/clip\.mp4\?.*X-Amz-Signature/);
    assert.ok(sentVideo, 'Telegram received the downloaded bytes as a multipart upload, not the R2 link');
  } finally { db.close(); }
});
