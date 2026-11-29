import test from 'node:test';
import assert from 'node:assert/strict';
import { emptySocialDraft, validateSocialDraft, validateSocialPublish, sanitizeSocialPlan, socialPlanPrompt, isSocialStatusRequest, socialActivitySummary, hashtagTags, normalizeYoutubeTags, youtubeTagsLength, type SocialAccount } from '../services/socialMedia';
import { encryptSocialToken, decryptSocialToken, signSocialState, verifySocialState } from '../backend/socialCrypto';
import { telegramCall, TelegramFailure } from '../backend/socialTelegram';
import { exchangeYoutubeCode, youtubeAccessToken, youtubeAuthUrl, youtubeChannelInfo, publishYoutubeVideo, YoutubeFailure } from '../backend/socialYoutube';
import { runSocialWorker } from '../backend/socialWorker';
import { requireSocialIdentity, validSocialWorkerSecret } from '../backend/socialRoutes';

const aid = '11111111-1111-4111-8111-111111111111';
const yid = '22222222-2222-4222-8222-222222222222';
const accounts: SocialAccount[] = [{ id: aid, name: 'Education', platform: 'telegram', external_id: '-1001234', username: 'education', active: true }];
const youtubeAccounts: SocialAccount[] = [...accounts, { id: yid, name: 'Education YT', platform: 'youtube', external_id: 'UC123', username: 'educationyt', active: true }];
const draft = { ...emptySocialDraft(), youtube_made_for_kids: false, title: 'Lesson', caption: 'Learn today', account_ids: [aid] };

test('social routes reject legacy anonymous soft mode and require an authenticated owner', () => {
  for (const uid of [undefined, 'anonymous', 'firebase-owner']) {
    let code = 200, passed = false;
    const response: any = { locals: { user: uid ? { uid } : undefined }, status: (v: number) => { code = v; return response; }, json: () => response };
    requireSocialIdentity({} as any, response, () => { passed = true; });
    assert.equal(passed, uid === 'firebase-owner');
    assert.equal(code, uid === 'firebase-owner' ? 200 : 401);
  }
});
test('worker requires an exact strong bearer secret, including safe handling of non-ASCII headers', () => {
  const secret = 's'.repeat(32);
  assert.equal(validSocialWorkerSecret(`Bearer ${secret}`, secret), true);
  for (const actual of ['', `Bearer ${'t'.repeat(32)}`, `Bearer ${'é'.repeat(32)}`]) assert.equal(validSocialWorkerSecret(actual, secret), false);
  assert.equal(validSocialWorkerSecret('Bearer short', 'short'), false);
  assert.equal(validSocialWorkerSecret('Bearer ', ''), false);
});

test('draft validation rejects invalid IDs, oversize source text and timezone-free schedules', () => {
  assert.throws(() => validateSocialDraft({ ...draft, account_ids: ['foreign-id'] }));
  assert.throws(() => validateSocialDraft({ ...draft, transcript: 'a'.repeat(60001) }));
  assert.throws(() => validateSocialDraft({ ...draft, scheduled_at: '2030-01-01T07:00' }));
  const valid = validateSocialDraft({ ...draft, scheduled_at: '2030-01-01T19:00:00+05:30', account_ids: [aid, aid] });
  assert.equal(valid.scheduled_at, '2030-01-01T13:30:00.000Z');
  assert.deepEqual(valid.account_ids, [aid]);
});
test('publish requires real active destinations, content and a future time; checks video caption length', () => {
  validateSocialPublish(draft, accounts);
  assert.throws(() => validateSocialPublish(draft, []), /connected/);
  assert.throws(() => validateSocialPublish(draft, [{ ...accounts[0], active: false }]));
  assert.throws(() => validateSocialPublish({ ...draft, caption: '' }, accounts), /caption or a video/);
  assert.throws(() => validateSocialPublish({ ...draft, scheduled_at: '2020-01-01T00:00:00Z' }, accounts), /future/);
  assert.throws(() => validateSocialPublish({ ...draft, asset_id: aid, caption: 'x'.repeat(1025) }, accounts), /1,024/);
});
test('YouTube destinations require a video and a short internal title; Telegram caption limits stay per-platform', () => {
  const withVideo = { ...draft, asset_id: aid, account_ids: [yid] };
  validateSocialPublish(withVideo, youtubeAccounts);
  assert.throws(() => validateSocialPublish({ ...draft, account_ids: [yid] }, youtubeAccounts), /requires an uploaded video/);
  assert.throws(() => validateSocialPublish({ ...withVideo, title: 'x'.repeat(101) }, youtubeAccounts), /100 characters/);
  // Mixing both destinations enforces Telegram's 1,024-character video caption cap, not YouTube's.
  assert.throws(() => validateSocialPublish({ ...draft, asset_id: aid, account_ids: [aid, yid], caption: 'x'.repeat(1025) }, youtubeAccounts), /1,024/);
  validateSocialPublish({ ...draft, asset_id: aid, account_ids: [aid, yid] }, youtubeAccounts);
});
test('AI plan cannot introduce foreign accounts, past dates, naive dates, or exceed caption limits', () => {
  const proposal = sanitizeSocialPlan({ account_ids: [aid, aid, 'foreign'], caption: 'a'.repeat(9000), scheduled_at: '2020-01-01T00:00:00Z' }, { ...draft, asset_id: aid }, accounts);
  assert.deepEqual(proposal.account_ids, [aid]);
  assert.equal(proposal.caption.length, 1024);
  assert.equal(proposal.scheduled_at, null);
  assert.equal(sanitizeSocialPlan({ scheduled_at: '2030-01-01T12:00' }, draft, accounts).scheduled_at, null);
  assert.match(socialPlanPrompt('Hindi caption', draft, accounts, '2026-11-28T10:00:00Z', 'Asia/Kolkata'), /User timezone: Asia\/Kolkata/);
});
test('command center preserves conversation context and returns bounded, reviewable actions', () => {
  const prompt = socialPlanPrompt('Kal ka schedule badlo', draft, accounts, '2026-11-28T10:00:00Z', 'Asia/Kolkata', { history: [{ role: 'user', text: 'Hindi caption banao' }], recentActivity: [{ status: 'queued' }] });
  assert.match(prompt, /AI Command Center/); assert.match(prompt, /Hindi caption banao/); assert.match(prompt, /needs_clarification/);
  const status = sanitizeSocialPlan({ action: 'status', needs_clarification: true }, draft, accounts);
  assert.equal(status.action, 'status'); assert.equal(status.needs_clarification, true);
  assert.equal(sanitizeSocialPlan({ action: 'delete_all_accounts' }, draft, accounts).action, 'draft');
});
test('status questions report actual queue counts and do not turn publishing commands into status reads', () => {
  assert.equal(isSocialStatusRequest('Meri publishing queue ka status batao'), true);
  assert.equal(isSocialStatusRequest('Video upload karo aur status batao'), false);
  assert.match(socialActivitySummary([{ status: 'published' }, { status: 'queued' }, { status: 'queued' }]), /Queued: 2/);
  assert.match(socialActivitySummary(null), /could not be loaded/);
  assert.equal(isSocialStatusRequest('Show the status of my publishing queue: how many posts are queued, processing, published, failed or uncertain, and which ones need my attention.'), true);
});
process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
test('credentials are encrypted, randomized, authenticated and bound to their owner', () => {
  const one = encryptSocialToken('123456:private-token', 'owner');
  const two = encryptSocialToken('123456:private-token', 'owner');
  assert.notEqual(one, two); assert.ok(!one.includes('private-token'));
  assert.equal(decryptSocialToken(one, 'owner'), '123456:private-token');
  assert.throws(() => decryptSocialToken(one, 'another-owner'));
  const altered = Buffer.from(one, 'base64'); altered[15] ^= 1;
  assert.throws(() => decryptSocialToken(altered.toString('base64'), 'owner'));
});
const mockFetch = (reply: any, status = 200) => (async () => new Response(JSON.stringify(reply), { status })) as typeof fetch;
test('provider rejection is retryable; network timeout, invalid JSON and gateway errors are uncertain without exposing token', async () => {
  await assert.rejects(telegramCall('SECRET', 'sendMessage', {}, mockFetch({ ok: false, error_code: 403, description: 'SECRET' }, 403)), (e: TelegramFailure) => !e.uncertain && !e.message.includes('SECRET'));
  await assert.rejects(telegramCall('SECRET', 'sendMessage', {}, (async () => { throw new Error('https://api.telegram.org/botSECRET'); }) as typeof fetch), (e: TelegramFailure) => e.uncertain && !e.message.includes('SECRET'));
  await assert.rejects(telegramCall('SECRET', 'sendMessage', {}, (async () => new Response('bad gateway', { status: 502 })) as typeof fetch), (e: TelegramFailure) => e.uncertain);
});

// Fake persistence exercises send/receipt failures without touching real channels.
function workerDb(options: { video?: boolean; receiptFailure?: boolean; active?: boolean } = {}) {
  let claimed = false;
  const receipts: any[] = [];
  const row = { id: 'delivery', owner_uid: 'owner', account_id: aid, post_id: 'post' };
  const values: Record<string, any> = {
    social_accounts: { ...accounts[0], active: options.active ?? true, token_enc: encryptSocialToken('secret', 'owner') },
    social_posts: { ...draft, asset_id: options.video ? aid : null },
    social_assets: { storage_path: 'owner/video.mp4' },
  };
  const db = {
    rpc: async () => ({ data: claimed ? [] : (claimed = true, [row]), error: null }),
    from: (table: string) => {
      let update: any;
      const q: any = { upsert: async () => ({ error: null }), select: () => q, eq: () => q,
        single: async () => ({ data: values[table], error: null }),
        update: (value: any) => { update = value; return q; },
        then: (resolve: any) => { receipts.push(update); return Promise.resolve({ error: options.receiptFailure && update?.status === 'published' ? { message: 'DB unavailable' } : null }).then(resolve); },
      }; return q;
    },
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://storage.example/video.mp4?token=private' }, error: null }) }) },
  };
  return { db: db as any, receipts };
}
const access = (async () => ({ status: 'active' })) as any;
test('worker publishes once and stores a per-channel receipt; repeat tick finds no work', async () => {
  const { db, receipts } = workerDb(); let sends = 0;
  const publish = async (_token: string, method: string, body: any) => { sends++; assert.equal(method, 'sendMessage'); assert.equal(body.chat_id, '-1001234'); return { message_id: 42 }; };
  assert.equal((await runSocialWorker(db, publish, access)).status, 'published');
  assert.equal((await runSocialWorker(db, publish, access)).processed, 0);
  assert.equal(sends, 1); assert.equal(receipts[0].published_url, 'https://t.me/education/42');
});
test('video publishing uses a short-lived signed media URL and only publishes the caption', async () => {
  const { db } = workerDb({ video: true });
  await runSocialWorker(db, async (_token, method, body: any) => {
    assert.equal(method, 'sendVideo'); assert.match(body.video, /token=private/); assert.equal(body.caption, draft.caption); assert.equal(body.transcript, undefined); return { message_id: 1 };
  }, access);
});
test('send timeout and receipt loss are uncertain; explicit rejection is failed', async () => {
  for (const uncertain of [false, true]) {
    const { db, receipts } = workerDb();
    await runSocialWorker(db, async () => { throw new TelegramFailure('Rejected', uncertain); }, access);
    assert.equal(receipts.at(-1).status, uncertain ? 'uncertain' : 'failed');
  }
  const { db, receipts } = workerDb({ receiptFailure: true });
  await runSocialWorker(db, async () => ({ message_id: 1 }), access);
  assert.equal(receipts.at(-1).status, 'uncertain');
});
test('an incomplete success receipt is uncertain, never incorrectly reported as published', async () => {
  const { db, receipts } = workerDb();
  await runSocialWorker(db, async () => ({}), access);
  assert.equal(receipts.at(-1).status, 'uncertain');
});
test('disconnected channels and blocked app users cannot send queued posts', async () => {
  for (const disconnected of [true, false]) {
    const { db, receipts } = workerDb({ active: !disconnected }); let sends = 0;
    await runSocialWorker(db, async () => { sends++; return {}; }, (async () => ({ status: 'blocked' })) as any);
    assert.equal(sends, 0); assert.equal(receipts.at(-1).status, 'failed');
  }
});


test('invalid AI schedule requires correction rather than silently approving immediate publication', () => {
  for (const scheduled_at of ['2020-01-01T12:00:00Z', '2030-01-01T12:00', 'invalid']) {
    assert.equal(sanitizeSocialPlan({ action: 'schedule', scheduled_at }, draft, accounts).needs_clarification, true);
  }
  assert.equal(sanitizeSocialPlan({ action: 'schedule', scheduled_at: '2030-01-01T12:00:00Z' }, draft, accounts).needs_clarification, false);
});
test('AI connect plans only accept the implemented platforms', () => {
  assert.equal(sanitizeSocialPlan({ action: 'connect', connect_platform: 'youtube' }, draft, accounts).connect_platform, 'youtube');
  assert.equal(sanitizeSocialPlan({ action: 'connect', connect_platform: 'telegram' }, draft, accounts).connect_platform, 'telegram');
  assert.equal(sanitizeSocialPlan({ action: 'connect', connect_platform: 'facebook' }, draft, accounts).connect_platform, 'facebook');
  assert.equal(sanitizeSocialPlan({ action: 'connect', connect_platform: 'instagram' }, draft, accounts).connect_platform, 'instagram');
  assert.equal(sanitizeSocialPlan({ action: 'connect', connect_platform: 'tiktok' }, draft, accounts).connect_platform, null);
  assert.equal(sanitizeSocialPlan({ action: 'connect' }, draft, accounts).connect_platform, null);
});

process.env.SOCIAL_YOUTUBE_CLIENT_ID = 'client-id';
process.env.SOCIAL_YOUTUBE_CLIENT_SECRET = 'client-secret';
process.env.SOCIAL_YOUTUBE_REDIRECT_URI = 'https://app.example/api/social/accounts/youtube/callback';
test('OAuth state is signed, owner-bound, tamper-evident and expires', () => {
  const state = signSocialState({ uid: 'owner', nonce: 'n', expires: Date.now() + 10000 });
  const verified = verifySocialState(state);
  assert.equal(verified?.uid, 'owner');
  assert.equal(verifySocialState('garbage'), null);
  const [body, mac] = state.split('.'); void mac;
  assert.equal(verifySocialState(`${body}.wrongmac000000000000000000000000000000000000000000000000000000`), null);
  assert.equal(verifySocialState(signSocialState({ uid: 'owner', nonce: 'n', expires: Date.now() - 1 })), null);
});
test('YouTube auth URL requests offline access and carries the signed state', () => {
  const url = youtubeAuthUrl('STATE123');
  assert.match(url, /access_type=offline/); assert.match(url, /state=STATE123/); assert.match(url, /client_id=client-id/);
});
test('YouTube code exchange and refresh require offline tokens and classify provider errors', async () => {
  const ok = (body: any) => (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  const exchanged = await exchangeYoutubeCode('CODE', ok({ refresh_token: 'r', access_token: 'a' }));
  assert.deepEqual(exchanged, { refreshToken: 'r', accessToken: 'a' });
  await assert.rejects(exchangeYoutubeCode('CODE', ok({ access_token: 'a' })), /offline access/);
  await assert.rejects(exchangeYoutubeCode('CODE', (async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as typeof fetch), /revoked/);
  assert.equal(await youtubeAccessToken('r', ok({ access_token: 'fresh' })), 'fresh');
  await assert.rejects(youtubeAccessToken('r', (async () => { throw new Error('net'); }) as typeof fetch), (e: YoutubeFailure) => e.uncertain);
});
test('YouTube channel lookup rejects a Google account with no channel', async () => {
  const withChannel = (async () => new Response(JSON.stringify({ items: [{ id: 'UC1', snippet: { title: 'My Channel', customUrl: '@my' } }] }), { status: 200 })) as typeof fetch;
  assert.deepEqual(await youtubeChannelInfo('token', withChannel), { external_id: 'UC1', username: 'my', name: 'My Channel' });
  await assert.rejects(youtubeChannelInfo('token', (async () => new Response(JSON.stringify({ items: [] }), { status: 200 })) as typeof fetch), /No YouTube channel/);
});
test('YouTube resumable upload needs a session location and a valid video id receipt', async () => {
  const video = { title: 'T', description: 'D', bytes: Buffer.from('mp4bytes'), madeForKids: false };
  const good = (async (url: any) => typeof url === 'string' && url.includes('uploadType=resumable')
    ? new Response(null, { status: 200, headers: { location: 'https://upload.example/session' } })
    : new Response(JSON.stringify({ id: 'VID1' }), { status: 200 })) as typeof fetch;
  assert.deepEqual(await publishYoutubeVideo('token', video, good), { id: 'VID1', url: 'https://youtu.be/VID1' });
  const noLocation = (async () => new Response(null, { status: 200, headers: {} })) as typeof fetch;
  await assert.rejects(publishYoutubeVideo('token', video, noLocation), (e: YoutubeFailure) => e.uncertain);
  const expired = (async () => new Response(null, { status: 401 })) as typeof fetch;
  await assert.rejects(publishYoutubeVideo('token', video, expired), /Reconnect this channel/);
});

function youtubeWorkerDb(options: { receiptFailure?: boolean; tags?: string[] | null; caption?: string } = {}) {
  let claimed = false;
  const receipts: any[] = [];
  const row = { id: 'delivery', owner_uid: 'owner', account_id: yid, post_id: 'post' };
  const values: Record<string, any> = {
    social_accounts: { ...youtubeAccounts[1], active: true, token_enc: encryptSocialToken('refresh-secret', 'owner') },
    social_posts: { ...draft, title: 'Episode one', asset_id: yid, youtube_tags: options.tags, caption: options.caption ?? draft.caption },
    social_assets: { storage_path: 'owner/video.mp4' },
  };
  const db = {
    rpc: async () => ({ data: claimed ? [] : (claimed = true, [row]), error: null }),
    from: (table: string) => {
      let update: any;
      const q: any = { upsert: async () => ({ error: null }), select: () => q, eq: () => q,
        single: async () => ({ data: values[table], error: null }),
        update: (value: any) => { update = value; return q; },
        then: (resolve: any) => { receipts.push(update); return Promise.resolve({ error: options.receiptFailure && update?.status === 'published' ? { message: 'DB unavailable' } : null }).then(resolve); },
      }; return q;
    },
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://storage.example/video.mp4?token=private' }, error: null }) }) },
  };
  return { db: db as any, receipts };
}
test('worker publishes YouTube deliveries by refreshing the access token and uploading downloaded bytes', async () => {
  const { db, receipts } = youtubeWorkerDb();
  const fetchBytes = async (url: string) => { assert.match(url, /token=private/); return new Response(new Uint8Array([1, 2, 3])); };
  let refreshed = '', uploaded: any;
  const refreshYoutube = async (token: string) => { refreshed = token; return 'ACCESS'; };
  const publishYoutube = async (accessToken: string, video: any) => { uploaded = { accessToken, video }; return { id: 'VID9', url: 'https://youtu.be/VID9' }; };
  const result = await runSocialWorker(db, telegramCall, access, publishYoutube, refreshYoutube, fetchBytes as any);
  assert.equal(result.status, 'published');
  assert.equal(refreshed, 'refresh-secret');
  assert.equal(uploaded.accessToken, 'ACCESS'); assert.equal(uploaded.video.title, 'Episode one'); assert.equal(uploaded.video.bytes.length, 3); assert.equal(uploaded.video.madeForKids, false);
  assert.equal(receipts.at(-1).published_url, 'https://youtu.be/VID9');
});
test('YouTube upload failures and lost receipts are classified the same way as Telegram failures', async () => {
  const { db: rejectedDb, receipts: rejectedReceipts } = youtubeWorkerDb();
  await runSocialWorker(rejectedDb, telegramCall, access, async () => { throw new YoutubeFailure('Rejected'); }, async () => 'ACCESS', (async () => new Response(new Uint8Array([1]))) as any);
  assert.equal(rejectedReceipts.at(-1).status, 'failed');
  const { db: uncertainDb, receipts: uncertainReceipts } = youtubeWorkerDb();
  await runSocialWorker(uncertainDb, telegramCall, access, async () => { throw new YoutubeFailure('Interrupted', true); }, async () => 'ACCESS', (async () => new Response(new Uint8Array([1]))) as any);
  assert.equal(uncertainReceipts.at(-1).status, 'uncertain');
});


test('YouTube audience validation and AI plans preserve booleans without coercing strings', () => {
  for (const value of [true, false]) {
    assert.equal(validateSocialDraft({ ...draft, youtube_made_for_kids: value }).youtube_made_for_kids, value);
    assert.equal(sanitizeSocialPlan({ youtube_made_for_kids: value }, emptySocialDraft(), accounts).youtube_made_for_kids, value);
  }
  assert.throws(() => validateSocialDraft({ ...draft, youtube_made_for_kids: 'false' }), /Yes or No/);
  assert.equal(sanitizeSocialPlan({ youtube_made_for_kids: 'false' }, emptySocialDraft(), accounts).youtube_made_for_kids, null);
  assert.equal(sanitizeSocialPlan({}, draft, accounts).youtube_made_for_kids, false);
  assert.throws(() => validateSocialPublish({ ...draft, asset_id: aid, account_ids: [yid], youtube_made_for_kids: null }, youtubeAccounts), /YouTube audience/);
});

test('YouTube upload sends explicit true and false audience declarations', async () => {
  for (const madeForKids of [true, false]) {
    let status: any;
    const fetcher = (async (_url: any, init: any) => {
      if (init.method === 'POST') {
        status = JSON.parse(init.body).status;
        return new Response(null, { status: 200, headers: { location: 'https://upload.example/session' } });
      }
      return new Response(JSON.stringify({ id: 'VID1' }), { status: 200 });
    }) as typeof fetch;
    await publishYoutubeVideo('token', { title: 'Lesson', description: 'Description', bytes: Buffer.from('video'), madeForKids }, fetcher);
    assert.equal(status.selfDeclaredMadeForKids, madeForKids);
  }
  let called = false;
  await assert.rejects(publishYoutubeVideo('token', { title: 'T', description: 'D', bytes: Buffer.from('v') } as any, (async () => { called = true; }) as any), /YouTube audience/);
  assert.equal(called, false);
});


test('YouTube keyword tags are generated separately, sanitized and preserved across follow-ups', () => {
  const source = { ...draft, caption: 'A lesson without hashtags' };
  const ai = sanitizeSocialPlan({ youtube_tags: [' Hindi lesson ', '#Study', 'study', null, '<topic>'] }, source, youtubeAccounts);
  assert.deepEqual(ai.youtube_tags, ['Hindi lesson', 'Study', 'topic']);
  assert.deepEqual(sanitizeSocialPlan({ scheduled_at: '2030-01-01T12:00:00Z' }, { ...source, youtube_tags: ai.youtube_tags }, youtubeAccounts).youtube_tags, ai.youtube_tags);
  assert.deepEqual(sanitizeSocialPlan({ youtube_tags: [] }, source, youtubeAccounts).youtube_tags, []);
  assert.deepEqual(sanitizeSocialPlan({}, { ...source, youtube_tags: [], caption: '#Study' }, youtubeAccounts).youtube_tags, []);
  assert.deepEqual(sanitizeSocialPlan({ youtube_tags: 'not an array' }, { ...source, youtube_tags: ['Keep'] }, youtubeAccounts).youtube_tags, ['Keep']);
  assert.match(socialPlanPrompt('Upload to YouTube', source, youtubeAccounts, '2026-11-28T10:00:00Z', 'Asia/Kolkata'), /youtube_tags/);
});

test('Hindi hashtags keep vowel marks and tags obey the actual YouTube character budget', () => {
  assert.deepEqual(hashtagTags('#हिंदी #पढ़ाई #शिक्षा #Study #study'), ['हिंदी', 'पढ़ाई', 'शिक्षा', 'Study']);
  assert.equal(youtubeTagsLength(['Foo Baz', 'tag']), 13);
  assert.equal(youtubeTagsLength([]), 0);
  assert.equal(youtubeTagsLength(normalizeYoutubeTags(['x'.repeat(500), 'extra'])), 500);
  assert.deepEqual(normalizeYoutubeTags(['x'.repeat(501), 'short']), ['short']);
  assert.deepEqual(validateSocialDraft({ ...draft, youtube_tags: [' first ', '', '#Study', 'study'] }).youtube_tags, ['first', 'Study']);
  assert.throws(() => validateSocialDraft({ ...draft, youtube_tags: ['a'.repeat(499), 'b'] }), /500 characters/);
  assert.throws(() => validateSocialDraft({ ...draft, youtube_tags: ['a '.repeat(249).trim(), 'x'] }), /500 characters/);
  assert.throws(() => validateSocialDraft({ ...draft, youtube_tags: 'tag' }), /list of keywords/);
});

test('worker sends keyword phrases without hashtags, supports legacy Hindi hashtags and honors explicit empty tags', async () => {
  for (const [tags, caption, expected] of [
    [['Hindi lesson', 'study tips'], 'No hashtags here', ['Hindi lesson', 'study tips']],
    [undefined, '#हिंदी #Study', ['हिंदी', 'Study']],
    [[], '#Study', []],
  ] as const) {
    const { db } = youtubeWorkerDb({ tags: tags == null ? undefined : [...tags], caption });
    let uploaded: any;
    const result = await runSocialWorker(db, telegramCall, access, async (_token, video) => { uploaded = video; return { id: 'VID', url: 'https://youtu.be/VID' }; }, async () => 'ACCESS', (async () => new Response(new Uint8Array([1]))) as typeof fetch);
    assert.equal(result.status, 'published');
    assert.deepEqual(uploaded.tags, expected);
  }
});

test('YouTube upload includes generated keyword tags in snippet.tags', async () => {
  let snippet: any;
  const fetcher = (async (_url: any, init: any) => {
    if (init.method === 'POST') {
      snippet = JSON.parse(init.body).snippet;
      return new Response(null, { status: 200, headers: { location: 'https://upload.example/session' } });
    }
    return new Response(JSON.stringify({ id: 'VID' }), { status: 200 });
  }) as typeof fetch;
  const plan = sanitizeSocialPlan({ youtube_tags: ['Hindi lesson', 'हिंदी', 'study tips'] }, draft, youtubeAccounts);
  const saved = validateSocialDraft({ ...draft, youtube_tags: plan.youtube_tags });
  await publishYoutubeVideo('token', { title: saved.title, description: 'No hashtags', bytes: Buffer.from('video'), madeForKids: false, tags: saved.youtube_tags! }, fetcher);
  assert.deepEqual(snippet.tags, ['Hindi lesson', 'हिंदी', 'study tips']);
});
