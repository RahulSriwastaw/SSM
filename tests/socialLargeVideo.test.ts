import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalSocialStore } from '../backend/socialLocalStore';
import { encryptSocialToken } from '../backend/socialCrypto';
import { bufferSource, fileSource, remoteSource } from '../backend/socialVideoSource';
import { completeMultipartR2, createMultipartR2, listPartsR2, presignPartR2, type R2Settings } from '../backend/socialR2';
import { publishYoutubeVideo } from '../backend/socialYoutube';
import { runSocialWorker } from '../backend/socialWorker';
import { emptySocialDraft, PLATFORM_VIDEO_LIMITS, SOCIAL_MAX_VIDEO_BYTES, SOCIAL_UPLOAD_PART_BYTES, validateSocialPublish, type SocialAccount } from '../services/socialMedia';

process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
const MB = 1024 * 1024;
const b2: R2Settings = { provider: 'b2', accountId: '', jurisdiction: '', region: 'us-east-005', bucket: 'tx-videos', accessKeyId: '005a1b2c3d4e5f60000000001', secret: 'K005abcdefghijklmnopqrstuvwxyz1' };
const store = () => new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-large-')));

test('limits: 2 GB uploads in 16 MB parts, with per-platform caps', () => {
  assert.equal(SOCIAL_MAX_VIDEO_BYTES, 2048 * MB);
  assert.equal(SOCIAL_UPLOAD_PART_BYTES % (256 * 1024), 0, 'YouTube needs 256 KB multiples');
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
  const accounts: SocialAccount[] = [
    { id: ids[0], platform: 'youtube', name: 'YT', external_id: 'UC1', username: null, active: true },
    { id: ids[1], platform: 'instagram', name: 'IG', external_id: '1', username: null, active: true },
    { id: ids[2], platform: 'telegram', name: 'TG', external_id: '-1001', username: null, active: true },
  ];
  const draft = { ...emptySocialDraft(), title: 'T', caption: 'C', asset_id: ids[0], youtube_made_for_kids: false };
  assert.doesNotThrow(() => validateSocialPublish({ ...draft, account_ids: [ids[0]] }, accounts, Date.now(), { assetSize: 1900 * MB }));
  assert.throws(() => validateSocialPublish({ ...draft, account_ids: ids }, accounts, Date.now(), { assetSize: 400 * MB }), /too large for Instagram \(max 300 MB\), Telegram \(max 50 MB\)/);
  assert.doesNotThrow(() => validateSocialPublish({ ...draft, account_ids: [ids[2]] }, accounts, Date.now(), { assetSize: 400 * MB, telegramMaxBytes: 2000 * MB }));
  assert.equal(PLATFORM_VIDEO_LIMITS.facebook, 1024 * MB);
});

test('local uploads accept parts in any order and reject non-MP4 or oversized parts', async () => {
  const db = store();
  try {
    const content = Buffer.concat([Buffer.from([0, 0, 0, 16, 102, 116, 121, 112]), Buffer.alloc(40, 7)]);
    const asset = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'big.mp4', storage_path: 'alice/big.mp4', size: content.length }).select('*').single()).data;
    db.writeMediaPart(asset.storage_path, 24, content.subarray(24));
    db.writeMediaPart(asset.storage_path, 0, content.subarray(0, 24));
    assert.deepEqual(db.readMedia(asset.storage_path), content);
    assert.throws(() => db.writeMediaPart(asset.storage_path, 40, Buffer.alloc(20)), /size/);
    const other = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'x.mp4', storage_path: 'alice/x.mp4', size: 16 }).select('*').single()).data;
    assert.throws(() => db.writeMediaPart(other.storage_path, 0, Buffer.alloc(16)), /not a valid MP4/);
  } finally { db.close(); }
});

test('video sources read exact byte ranges from memory, disk and cloud (HTTP Range)', async () => {
  const bytes = Buffer.from('0123456789abcdef');
  assert.equal((await bufferSource(bytes).read(4, 8)).toString(), '4567');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'src-')), 'v.mp4'); fs.writeFileSync(file, bytes);
  assert.equal((await fileSource(file, bytes.length).read(10, 16)).toString(), 'abcdef');
  const ranges: string[] = [];
  const remote = remoteSource(bytes.length, async () => 'https://bucket.example/v?sig', (async (_url: any, init: any) => {
    const range = init?.headers?.Range as string | undefined; if (range) ranges.push(range);
    if (!range) return new Response(bytes);
    const [, s, e] = /bytes=(\d+)-(\d+)/.exec(range)!.map(Number);
    return new Response(bytes.subarray(s, e + 1), { status: 206 });
  }) as typeof fetch);
  assert.equal((await remote.read(2, 6)).toString(), '2345');
  assert.deepEqual(ranges, ['bytes=2-5']);
  const downloaded = await remote.file();
  assert.equal(fs.readFileSync(downloaded.path).toString(), bytes.toString());
  await downloaded.cleanup(); assert.equal(fs.existsSync(downloaded.path), false);
});

test('S3 multipart: start, per-part presigned links, part list from the bucket, and completion', async () => {
  const seen: { method: string; url: string; body?: string }[] = [];
  const fetcher = (async (req: Request) => {
    const url = new URL(req.url); seen.push({ method: req.method, url: req.url, body: req.method === 'POST' ? await req.text() : undefined });
    if (req.method === 'POST' && url.searchParams.has('uploads')) return new Response('<InitiateMultipartUploadResult><UploadId>UP-1</UploadId></InitiateMultipartUploadResult>');
    if (req.method === 'GET' && !url.searchParams.get('part-number-marker')) return new Response('<ListPartsResult><IsTruncated>true</IsTruncated><NextPartNumberMarker>1</NextPartNumberMarker><Part><PartNumber>1</PartNumber><ETag>&quot;e1&quot;</ETag><Size>16777216</Size></Part></ListPartsResult>');
    if (req.method === 'GET') return new Response('<ListPartsResult><IsTruncated>false</IsTruncated><Part><PartNumber>2</PartNumber><ETag>"e2"</ETag><Size>100</Size></Part></ListPartsResult>');
    return new Response('<CompleteMultipartUploadResult/>');
  }) as unknown as typeof fetch;
  assert.equal(await createMultipartR2(b2, 'textextract/a/v.mp4', fetcher), 'UP-1');
  const parts = await listPartsR2(b2, 'textextract/a/v.mp4', 'UP-1', fetcher);
  assert.deepEqual(parts, [{ partNumber: 1, etag: '"e1"', size: 16777216 }, { partNumber: 2, etag: '"e2"', size: 100 }]);
  await completeMultipartR2(b2, 'textextract/a/v.mp4', 'UP-1', parts, fetcher);
  assert.match(seen.at(-1)!.body!, /<Part><PartNumber>1<\/PartNumber><ETag>"e1"<\/ETag><\/Part><Part><PartNumber>2/);
  const link = new URL(await presignPartR2(b2, 'textextract/a/v.mp4', 'UP-1', 3));
  assert.equal(link.searchParams.get('partNumber'), '3'); assert.equal(link.searchParams.get('uploadId'), 'UP-1'); assert.ok(link.searchParams.get('X-Amz-Signature'));
  await assert.rejects(completeMultipartR2(b2, 'k', 'UP-1', parts, (async () => new Response('<Error><Code>InvalidPart</Code></Error>')) as typeof fetch), /rejected the upload step/);
});

test('YouTube uploads large videos in 16 MB parts and resumes after a dropped connection', async () => {
  const size = SOCIAL_UPLOAD_PART_BYTES * 2 + 1000;
  const source = { size, read: async (s: number, e: number) => Buffer.alloc(e - s, 1), file: async () => { throw new Error('unused'); } };
  const puts: string[] = [];
  let received = 0, dropped = false;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes('uploadType=resumable')) { assert.equal(init.headers['X-Upload-Content-Length'], String(size)); return new Response(null, { status: 200, headers: { location: 'https://upload.example/s' } }); }
    const range = init.headers['Content-Range'] as string; puts.push(range);
    if (range === `bytes */${size}`) return new Response(null, { status: 308, headers: received ? { range: `bytes=0-${received - 1}` } : {} });
    const [, s, e] = /bytes (\d+)-(\d+)\//.exec(range)!.map(Number);
    if (s === SOCIAL_UPLOAD_PART_BYTES && !dropped) { dropped = true; received = e + 1; throw new Error('socket hang up'); } // arrived, but the reply was lost
    received = e + 1;
    return e + 1 === size ? new Response(JSON.stringify({ id: 'BIG1' }), { status: 200 }) : new Response(null, { status: 308, headers: { range: `bytes=0-${e}` } });
  }) as typeof fetch;
  const result = await publishYoutubeVideo('token', { title: 'T', description: 'D', source, madeForKids: false }, fetcher);
  assert.equal(result.id, 'BIG1');
  assert.deepEqual(puts, [`bytes 0-${SOCIAL_UPLOAD_PART_BYTES - 1}/${size}`, `bytes ${SOCIAL_UPLOAD_PART_BYTES}-${2 * SOCIAL_UPLOAD_PART_BYTES - 1}/${size}`, `bytes */${size}`, `bytes ${2 * SOCIAL_UPLOAD_PART_BYTES}-${size - 1}/${size}`]);
});

test('Instagram uses video_url for cloud videos (no direct upload), waits for processing, and explains failures', async () => {
  const { publishInstagramReel, MetaFailure } = await import('../backend/socialMeta');
  const calls: string[] = []; let polls = 0, waits = 0;
  const fetcher = (async (url: any, init: any) => {
    const u = new URL(url); calls.push(u.hostname + u.pathname);
    if (u.pathname.endsWith('/media')) { assert.equal(init.body.get('video_url'), 'https://s3.example/v.mp4?sig'); assert.equal(init.body.get('upload_type'), null); return new Response(JSON.stringify({ id: '555' })); }
    if (u.pathname.endsWith('/555')) return new Response(JSON.stringify({ status_code: ++polls < 4 ? 'IN_PROGRESS' : 'FINISHED' }));
    if (u.pathname.endsWith('/media_publish')) return new Response(JSON.stringify({ id: '777' }));
    return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/reel/x/' }));
  }) as typeof fetch;
  const result = await publishInstagramReel('PAGE', '123', { caption: '', videoUrl: 'https://s3.example/v.mp4?sig' }, fetcher, async () => { waits++; });
  assert.equal(result.id, '777'); assert.equal(waits, 3);
  assert.ok(!calls.some(c => c.startsWith('rupload.facebook.com')), 'no direct upload when Instagram can fetch the link');
  // The real failure seen in production: Meta refuses the direct upload host for this connection type.
  const refused = (async (url: any) => new URL(url).hostname === 'rupload.facebook.com'
    ? new Response(JSON.stringify({ debug_info: { retriable: false, type: 'ProcessingFailedError', message: 'Request processing failed' } }), { status: 400 })
    : new Response(JSON.stringify({ id: '555' }))) as typeof fetch;
  await assert.rejects(publishInstagramReel('PAGE', '123', { caption: '', bytes: Buffer.from('v') }, refused, async () => {}), (e: InstanceType<typeof MetaFailure>) => /Connect cloud video storage/.test(e.message) && !e.uncertain);
  const reason = (async (url: any) => new URL(url).pathname.endsWith('/media')
    ? new Response(JSON.stringify({ error: { code: 100, message: 'Invalid parameter', error_user_msg: 'The video URL EAAtokenXYZ123 https://x.y/a could not be downloaded' } }), { status: 400 })
    : new Response('{}')) as typeof fetch;
  await assert.rejects(publishInstagramReel('PAGE', '123', { caption: '', videoUrl: 'https://s3.example/v' }, reason, async () => {}),
    (e: Error) => /the Instagram Reel setup \(code 100\): The video URL … … could not be downloaded\./.test(e.message) && !/EAA|https/.test(e.message));
});

test('worker streams a large local video to LinkedIn without loading it whole, and blocks platforms it is too big for', async () => {
  const db = store();
  try {
    const big = 60 * MB;
    const asset = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'big.mp4', storage_path: 'alice/big.mp4', size: big }).select('*').single()).data;
    const header = Buffer.from([0, 0, 0, 16, 102, 116, 121, 112]);
    db.writeMediaPart(asset.storage_path, 0, header); db.writeMediaPart(asset.storage_path, big - 1, Buffer.from([9]));
    await db.from('social_assets').update({ status: 'ready' }).eq('id', asset.id);
    const add = async (platform: string, external_id: string, credential: object) => (await db.from('social_accounts').insert({ owner_uid: 'alice', platform, external_id, name: platform, active: true, token_enc: encryptSocialToken(JSON.stringify(credential), 'alice') }).select('*').single()).data;
    const linkedin = await add('linkedin', 'abc123', { token: 'LI', expires_at: new Date(Date.now() + 86400000).toISOString() });
    const discord = await add('discord', '1', { url: 'https://discord.com/api/webhooks/123456789012345678/' + 'T'.repeat(68) });
    const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), title: 'Big', caption: 'Hi', asset_id: asset.id, account_ids: [linkedin.id, discord.id], owner_uid: 'alice' }).select('*').single()).data;
    assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
    let streamed: any = null, discordCalled = false;
    const channels = {
      linkedin: async (_c: any, _m: string, p: any) => { streamed = p; return { id: 'urn:li:share:1', url: 'https://www.linkedin.com/feed/update/urn:li:share:1/' }; },
      discord: async () => { discordCalled = true; return { id: '1', url: null }; },
    };
    const statuses = [];
    for (let i = 0; i < 2; i++) statuses.push((await runSocialWorker(db, undefined, async () => ({ status: 'approved' } as any), undefined, undefined, fetch, undefined, undefined, channels as any)).status);
    assert.deepEqual(statuses.sort(), ['failed', 'published']);
    assert.equal(streamed.bytes, undefined); assert.equal(streamed.source.size, big);
    assert.equal((await streamed.source.read(0, 8)).toString('ascii', 4, 8), 'ftyp');
    assert.equal(discordCalled, false);
    const failed = (await db.from('social_deliveries').select('*').eq('status', 'failed').single()).data;
    assert.match(failed.error, /larger than discord accepts \(10 MB\)/);
  } finally { db.close(); }
});
