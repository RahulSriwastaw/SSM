import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalSocialStore } from '../backend/socialLocalStore';
import { encryptSocialToken } from '../backend/socialCrypto';
import { imageType, loadThumbnail, saveThumbnail, thumbnailLink } from '../backend/socialImages';
import { publishYoutubeVideo, setYoutubeThumbnail } from '../backend/socialYoutube';
import { publishFacebookPost, publishInstagramReel } from '../backend/socialMeta';
import { runSocialWorker } from '../backend/socialWorker';
import { contentFor, emptySocialDraft, validateSocialDraft } from '../services/socialMedia';

process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 2)]);
const b64 = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;
const store = () => new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-thumbs-')));

test('thumbnails accept only real JPG/PNG within the size limits and are stored per owner', async () => {
  const db = store();
  try {
    assert.equal(imageType(JPEG), 'image/jpeg'); assert.equal(imageType(PNG), 'image/png'); assert.equal(imageType(Buffer.from('<svg/>')), null);
    await assert.rejects(saveThumbnail(db, 'alice', { image: Buffer.from('not an image').toString('base64') }), /JPG or PNG/);
    await assert.rejects(saveThumbnail(db, 'alice', { image: b64(Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024)])) }), /up to 2048 KB/);
    await assert.rejects(saveThumbnail(db, 'alice', { image: b64(JPEG), small: b64(PNG) }), /Small thumbnail must be JPEG/);
    const saved = await saveThumbnail(db, 'alice', { name: 'cover.jpg', image: b64(JPEG), small: b64(JPEG), width: 1280, height: 720 });
    assert.deepEqual((await loadThumbnail(db, 'alice', saved.id))!.bytes, JPEG);
    assert.equal((await loadThumbnail(db, 'alice', saved.id, true))!.type, 'image/jpeg');
    await assert.rejects(loadThumbnail(db, 'bob', saved.id), /not found/);
    assert.equal(await thumbnailLink(db, 'alice', saved.id), null, 'local images have no public link (Instagram covers need cloud storage)');
  } finally { db.close(); }
});

test('posts and per-account versions carry a thumbnail; an account version overrides the post', () => {
  const [A, B, T1, T2] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
  const draft = validateSocialDraft({ ...emptySocialDraft(), title: 'T', account_ids: [A, B], thumbnail_id: T1, variants: { [B]: { thumbnail_id: T2 } } });
  assert.equal(contentFor(draft, A).thumbnail_id, T1);
  assert.equal(contentFor(draft, B).thumbnail_id, T2);
  assert.throws(() => validateSocialDraft({ ...emptySocialDraft(), title: 'T', account_ids: [], thumbnail_id: 'nope' }), /Invalid item ID/);
});

test('YouTube sets the thumbnail after upload and reports an unverified channel without failing', async () => {
  const calls: string[] = [];
  const ok = (async (url: any, init: any) => {
    const u = String(url); calls.push(u.split('?')[0]);
    if (u.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { location: 'https://upload.example/s' } });
    if (u.includes('thumbnails/set')) { assert.equal(init.headers['Content-Type'], 'image/jpeg'); return new Response('{}', { status: 200 }); }
    return new Response(JSON.stringify({ id: 'VID' }), { status: 200 });
  }) as typeof fetch;
  const result = await publishYoutubeVideo('t', { title: 'T', description: 'D', bytes: Buffer.from('v'), madeForKids: false, thumbnail: { bytes: JPEG, type: 'image/jpeg' } }, ok);
  assert.equal(result.note, undefined);
  assert.ok(calls.includes('https://www.googleapis.com/upload/youtube/v3/thumbnails/set'));
  assert.match((await setYoutubeThumbnail('t', 'VID', { bytes: JPEG, type: 'image/jpeg' }, (async () => new Response('{}', { status: 403 })) as typeof fetch))!, /verify the channel by phone/);
});

test('Facebook sends the thumbnail with the video, Instagram passes a cover link', async () => {
  let form: FormData | null = null;
  await publishFacebookPost('PAGE', '123', { title: 'T', caption: 'C', bytes: Buffer.from('v'), thumb: { bytes: JPEG, type: 'image/jpeg' } }, (async (_u: any, init: any) => { form = init.body; return new Response(JSON.stringify({ id: '1_2' })); }) as typeof fetch);
  assert.ok(form!.get('thumb') instanceof Blob);
  let cover = '';
  await publishInstagramReel('PAGE', '777', { caption: '', videoUrl: 'https://s3.example/v', coverUrl: 'https://s3.example/c.jpg' }, (async (url: any, init: any) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/media')) { cover = init.body.get('cover_url'); return new Response(JSON.stringify({ id: '5' })); }
    if (u.pathname.endsWith('/5')) return new Response(JSON.stringify({ status_code: 'FINISHED' }));
    if (u.pathname.endsWith('/media_publish')) return new Response(JSON.stringify({ id: '9' }));
    return new Response('{}');
  }) as typeof fetch, async () => {});
  assert.equal(cover, 'https://s3.example/c.jpg');
});

test('worker sends Telegram the small thumbnail and notes when Instagram cannot get a cover', async () => {
  const db = store();
  try {
    const video = Buffer.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
    const asset = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'v.mp4', storage_path: 'alice/v.mp4', size: video.length }).select('*').single()).data;
    db.writeMedia(asset.storage_path, video); await db.from('social_assets').update({ status: 'ready' }).eq('id', asset.id);
    const thumb = await saveThumbnail(db, 'alice', { image: b64(JPEG), small: b64(JPEG) });
    const tg = (await db.from('social_accounts').insert({ owner_uid: 'alice', platform: 'telegram', external_id: '-1001', name: 'TG', active: true, token_enc: encryptSocialToken('1:' + 'a'.repeat(30), 'alice') }).select('*').single()).data;
    const ig = (await db.from('social_accounts').insert({ owner_uid: 'alice', platform: 'instagram', external_id: '777', name: 'IG', active: true, token_enc: encryptSocialToken('PAGE', 'alice') }).select('*').single()).data;
    const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'T', caption: 'C', asset_id: asset.id, account_ids: [tg.id, ig.id], thumbnail_id: thumb.id }).select('*').single()).data;
    assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
    let telegramThumb: Blob | null = null;
    const access = async () => ({ status: 'approved' } as any);
    for (let i = 0; i < 2; i++) await runSocialWorker(db, (async (_t: string, _m: string, body: any) => { telegramThumb = body.get('thumbnail'); return { message_id: 4 }; }) as any, access, undefined, undefined, fetch, undefined,
      (async () => ({ id: '9', url: null })) as any);
    assert.ok(telegramThumb instanceof Blob); assert.equal((telegramThumb as unknown as Blob).size, JPEG.length);
    const deliveries = (await db.from('social_deliveries').select('*')).data;
    assert.ok(deliveries.every((d: any) => d.status === 'published'));
    assert.match(deliveries.find((d: any) => d.account_id === ig.id).error, /Instagram needs the thumbnail in cloud video storage/);
  } finally { db.close(); }
});
