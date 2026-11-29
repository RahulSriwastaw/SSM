import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createHmac } from 'node:crypto';
import { loadMetaSettings, validateMetaSettings } from '../backend/socialMetaSettings';
import { createServer } from 'node:http';
import { discoverMetaAccounts, metaAuthUrl, metaOAuthReady, MetaFailure, verifyMetaApp, publishFacebookPost, publishInstagramReel } from '../backend/socialMeta';
import { registerAccountEditRoutes } from '../backend/socialAccountRoutes';
import { registerMetaRoutes } from '../backend/socialMetaRoutes';
import { LocalSocialStore } from '../backend/socialLocalStore';
import { decryptSocialToken, encryptSocialToken } from '../backend/socialCrypto';
import { emptySocialDraft, validateSocialPublish } from '../services/socialMedia';
import { runSocialWorker } from '../backend/socialWorker';
import { telegramCall } from '../backend/socialTelegram';
import { publishYoutubeVideo, youtubeAccessToken } from '../backend/socialYoutube';

process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
process.env.SOCIAL_META_APP_ID = 'APP1';
process.env.SOCIAL_META_APP_SECRET = 'APP-SECRET';
process.env.SOCIAL_META_REDIRECT_URI = 'https://app.example/api/social/accounts/meta/callback';
process.env.SOCIAL_META_GRAPH_VERSION = 'v26.0';
const json = (body: any, status = 200) => new Response(JSON.stringify(body), { status });
const choices = [{ external_id: '123', name: 'My Page', username: null, token: 'PAGE-SECRET' }, { external_id: '456', name: 'Other Page', username: null, token: 'OTHER-SECRET' }];
async function fixture(fn: (db: LocalSocialStore, base: string, discoveries: string[], snapshots: any[]) => Promise<void>, verifier: typeof verifyMetaApp = async settings => ({ id: settings.appId, name: 'Verified Test App' })) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'social-meta-test-'));
  const db = new LocalSocialStore(root), app = express(), discoveries: string[] = [], snapshots: any[] = [];
  app.use(express.json());
  registerMetaRoutes(app, [(req, res, next) => {
    const uid = req.headers.authorization?.replace('Bearer ', '');
    if (!uid) return void res.status(401).json({ error: 'Sign in.' });
    res.locals.user = { uid }; next();
  }], db, async (code, platform, _fetcher, settings) => { discoveries.push(`${code}:${platform}`); snapshots.push(settings); return choices; }, verifier);
  registerAccountEditRoutes(app, [(req, res, next) => {
    const uid = req.headers.authorization?.replace('Bearer ', '');
    if (!uid) return void res.sendStatus(401);
    res.locals.user = { uid }; next();
  }], db);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/social/accounts/meta`;
  try { await fn(db, base, discoveries, snapshots); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
const headers = { Authorization: 'Bearer alice', 'Content-Type': 'application/json' };
async function start(base: string, platform = 'facebook') {
  const response = await fetch(`${base}/start?platform=${platform}`, { headers });
  assert.equal(response.status, 200);
  const { url } = await response.json();
  const state = new URL(url).searchParams.get('state')!;
  const cookie = response.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Lax/);
  return { state, cookie: cookie.split(';')[0] };
}
async function callback(base: string, state: string, cookie: string) {
  return fetch(`${base}/callback?state=${encodeURIComponent(state)}&code=CODE`, { redirect: 'manual', headers: { Cookie: cookie } });
}

test('Meta login requests platform-specific scopes and never puts the app secret in its URL', () => {
  assert.equal(metaOAuthReady(), true);
  const facebook = new URL(metaAuthUrl('STATE', 'facebook'));
  assert.equal(facebook.searchParams.get('state'), 'STATE');
  assert.match(facebook.searchParams.get('scope')!, /pages_manage_posts/);
  assert.doesNotMatch(facebook.href, /APP-SECRET|instagram_content_publish/);
  assert.match(metaAuthUrl('STATE', 'instagram'), /instagram_content_publish/);
});
test('Meta discovery exchanges long-lived tokens, checks permissions and safely paginates Page choices', async () => {
  const urls: URL[] = [];
  const fetcher = (async (url: any, init: any) => {
    const parsed = new URL(url); urls.push(parsed);
    if (parsed.pathname.endsWith('/oauth/access_token')) return json({ access_token: 'USER-TOKEN' });
    assert.equal(init.headers.Authorization, 'Bearer USER-TOKEN');
    if (parsed.pathname.endsWith('/me/permissions')) return json({ data: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].map(permission => ({ permission, status: 'granted' })) });
    if (!parsed.searchParams.has('after')) return json({ data: [{ id: '123', name: 'Page', access_token: 'PAGE', tasks: ['CREATE_CONTENT'] }, { id: '999', name: 'Ads only', access_token: 'NO', tasks: ['ADVERTISE'] }], paging: { cursors: { after: 'CURSOR' }, next: 'https://attacker.example/?access_token=SECRET' } });
    return json({ data: [{ id: '456', name: 'Page two', access_token: 'PAGE2', tasks: ['MANAGE'] }] });
  }) as typeof fetch;
  const found = await discoverMetaAccounts('CODE', 'facebook', fetcher);
  assert.deepEqual(found.map(a => a.external_id), ['123', '456']);
  assert.ok(urls.every(u => u.hostname === 'graph.facebook.com'));
  assert.equal(urls.at(-1)?.searchParams.get('after'), 'CURSOR');
  assert.ok(urls.some(u => u.searchParams.get('grant_type') === 'fb_exchange_token'));
});
test('Instagram discovery finds linked professional accounts and rejects missing permissions or personal-only accounts', async () => {
  const mock = (permissions: string[], linked: boolean) => (async (url: any) => {
    if (String(url).includes('/oauth/access_token')) return json({ access_token: 'USER' });
    if (String(url).includes('/me/permissions')) return json({ data: permissions.map(permission => ({ permission, status: 'granted' })) });
    return json({ data: [{ id: '123', name: 'Page', access_token: 'PAGE', tasks: ['CREATE_CONTENT'], ...(linked ? { instagram_business_account: { id: '777', username: 'myinsta', name: 'My Insta' } } : {}) }] });
  }) as typeof fetch;
  const permissions = ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish'];
  const found = await discoverMetaAccounts('CODE', 'instagram', mock(permissions, true));
  assert.equal(found[0].external_id, '777'); assert.equal(found[0].token, 'PAGE');
  await assert.rejects(discoverMetaAccounts('CODE', 'instagram', mock(permissions.slice(0, 3), true)), /permissions/);
  await assert.rejects(discoverMetaAccounts('CODE', 'instagram', mock(permissions, false)), /Business\/Creator/);
});
test('Meta OAuth is browser-bound, owner-scoped, one-use, encrypted, and saves only selected accounts', async () => fixture(async (db, base, discoveries) => {
  assert.equal((await fetch(`${base}/start?platform=facebook`)).status, 401);
  const { state, cookie } = await start(base);
  assert.match((await callback(base, state, 'wrong=cookie')).headers.get('location')!, /meta_error/);
  assert.equal(discoveries.length, 0);
  const redirect = await callback(base, state, cookie);
  const id = new URL(redirect.headers.get('location')!, 'https://app.example').searchParams.get('session')!;
  assert.ok(id); assert.equal(discoveries.length, 1);
  const stored = (await db.from('social_oauth_sessions').select('*').eq('id', id).single()).data;
  assert.doesNotMatch(stored.payload_enc, /PAGE-SECRET/);
  assert.equal(JSON.parse(decryptSocialToken(stored.payload_enc, 'alice')).accounts[0].token, 'PAGE-SECRET');
  assert.equal((await fetch(`${base}/sessions/${id}`, { headers: { Authorization: 'Bearer bob' } })).status, 400);
  const available = await (await fetch(`${base}/sessions/${id}`, { headers })).json();
  assert.equal(available.accounts.length, 2); assert.equal(available.accounts[0].token, undefined);
  assert.doesNotMatch(JSON.stringify(available), /SECRET|access_token|token_enc/);
  assert.match((await callback(base, state, cookie)).headers.get('location')!, /meta_error/);
  assert.equal(discoveries.length, 1);
  assert.equal((await fetch(`${base}/sessions/${id}`, { headers, method: 'POST', body: JSON.stringify({ account_ids: ['unlisted'] }) })).status, 400);
  const saved = await fetch(`${base}/sessions/${id}`, { headers, method: 'POST', body: JSON.stringify({ account_ids: ['123'] }) });
  assert.equal(saved.status, 200); assert.doesNotMatch(await saved.text(), /SECRET|token_enc/);
  const accounts = (await db.from('social_accounts').select('*')).data;
  assert.equal(accounts.length, 1); assert.equal(accounts[0].external_id, '123');
  assert.equal(decryptSocialToken(accounts[0].token_enc, 'alice'), 'PAGE-SECRET');
  assert.equal((await db.from('social_oauth_sessions').select('*').eq('id', id).single()).data.payload_enc, '');
  assert.equal((await fetch(`${base}/sessions/${id}`, { headers, method: 'POST', body: JSON.stringify({ account_ids: ['456'] }) })).status, 400);
}));
test('expired Meta sessions cannot be exchanged or used to save connections', async () => fixture(async (db, base, discoveries) => {
  const { state, cookie } = await start(base, 'instagram');
  const id = (await db.from('social_oauth_sessions').select('id').single()).data.id;
  await db.from('social_oauth_sessions').update({ expires_at: '2020-01-01T00:00:00Z' }).eq('id', id);
  assert.match((await callback(base, state, cookie)).headers.get('location')!, /meta_error/);
  assert.equal(discoveries.length, 0);
  assert.equal((await db.from('social_accounts').select('*')).data.length, 0);
}));
test('Facebook publishing uses Page text or multipart video, with uncertain receipts handled safely', async () => {
  const fetcher = (async (url: any, init: any) => {
    assert.equal(init.headers.Authorization, 'Bearer PAGE');
    if (String(url).includes('/videos')) { assert.ok(init.body instanceof FormData); assert.equal(init.body.get('description'), 'Caption'); assert.ok(init.body.get('source') instanceof Blob); }
    else { assert.equal(init.body.get('message'), 'Caption'); }
    return json({ id: '123_456' });
  }) as typeof fetch;
  await publishFacebookPost('PAGE', '123', { title: 'Video', caption: 'Caption' }, fetcher);
  await publishFacebookPost('PAGE', '123', { title: 'Video', caption: 'Caption', bytes: Buffer.from('video') }, fetcher);
  await assert.rejects(publishFacebookPost('PAGE', '123', { title: 'T', caption: 'C' }, (async () => { throw new Error('NETWORK SECRET'); }) as typeof fetch), (e: MetaFailure) => e.uncertain && !e.message.includes('SECRET'));
  await assert.rejects(publishFacebookPost('PAGE', '123', { title: 'T', caption: 'C' }, (async () => json({ error: { code: 190, message: 'TOKEN SECRET' } }, 400)) as typeof fetch), (e: MetaFailure) => !e.uncertain && /Reconnect/.test(e.message));
});
test('Instagram uploads local bytes, waits for readiness, publishes once and tolerates missing permalink', async () => {
  const calls: string[] = []; let statusCalls = 0, waited = 0;
  const fetcher = (async (url: any, init: any) => {
    const parsed = new URL(url); calls.push(parsed.pathname);
    if (parsed.hostname === 'rupload.facebook.com') { assert.ok(init.body instanceof Uint8Array); assert.equal(init.headers.offset, '0'); return json({ success: true }); }
    if (parsed.pathname.endsWith('/media')) { assert.equal(init.body.get('media_type'), 'REELS'); assert.equal(init.body.get('upload_type'), 'resumable'); return json({ id: '111' }); }
    if (parsed.pathname.endsWith('/111')) return json({ status_code: ++statusCalls === 1 ? 'IN_PROGRESS' : 'FINISHED' });
    if (parsed.pathname.endsWith('/media_publish')) return json({ id: '222' });
    throw new Error('permalink lookup failed');
  }) as typeof fetch;
  const result = await publishInstagramReel('PAGE', '777', { caption: 'Caption', bytes: Buffer.from('video') }, fetcher, async () => { waited++; });
  assert.deepEqual(result, { id: '222', url: null }); assert.equal(waited, 1);
  assert.equal(calls.filter(p => p.endsWith('/media_publish')).length, 1);
  assert.ok(calls.some(p => p === '/ig-api-upload/v26.0/111'));
});
test('Instagram processing failures never send a publish request; final publish timeouts are uncertain', async () => {
  for (const status of ['ERROR', 'IN_PROGRESS', 'FINISHED']) {
    let publishes = 0;
    const fetcher = (async (url: any) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'rupload.facebook.com') return json({ success: true });
      if (parsed.pathname.endsWith('/media')) return json({ id: '111' });
      if (parsed.pathname.endsWith('/111')) return json({ status_code: status });
      publishes++; throw new Error('timeout');
    }) as typeof fetch;
    await assert.rejects(publishInstagramReel('PAGE', '777', { caption: 'C', bytes: Buffer.from('v') }, fetcher, async () => {}), (e: MetaFailure) => e.uncertain === (status === 'FINISHED'));
    assert.equal(publishes, status === 'FINISHED' ? 1 : 0);
  }
});
test('Meta destinations validate media and worker routes text and local video to the correct provider', async () => fixture(async (db) => {
  const userAccess = async () => ({ status: 'approved' } as any);
  for (const platform of ['facebook', 'instagram'] as const) {
    const account = (await db.from('social_accounts').insert({ owner_uid: 'alice', platform, external_id: platform === 'facebook' ? '123' : '777', name: platform, token_enc: encryptSocialToken('PAGE', 'alice') }).select('*').single()).data;
    let draft = { ...emptySocialDraft(), title: 'Title', caption: 'Caption', account_ids: [account.id] };
    let asset: any;
    if (platform === 'instagram') {
      assert.throws(() => validateSocialPublish(draft, [account]), /MP4 video/);
      const bytes = Buffer.from('0000ftypvideo');
      asset = (await db.from('social_assets').insert({ owner_uid: 'alice', name: 'clip.mp4', storage_path: 'alice/clip.mp4', size: bytes.length }).select('*').single()).data;
      db.writeMedia(asset.storage_path, bytes); await db.from('social_assets').update({ status: 'ready' }).eq('id', asset.id);
      draft = { ...draft, asset_id: asset.id };
      assert.throws(() => validateSocialPublish({ ...draft, caption: 'a'.repeat(2201) }, [account]), /2,200/);
    }
    const post = (await db.from('social_posts').insert({ ...draft, owner_uid: 'alice' }).select('*').single()).data;
    assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
    let destination = '';
    const result = await runSocialWorker(db, telegramCall, userAccess, publishYoutubeVideo, youtubeAccessToken, fetch,
      async (_token, _id, post) => { destination = 'facebook'; assert.equal(post.bytes, undefined); return { id: '123_456', url: 'https://www.facebook.com/123_456' }; },
      async (_token, _id, post) => { destination = 'instagram'; assert.equal(post.bytes.toString(), '0000ftypvideo'); return { id: '222', url: null }; });
    assert.equal(result.status, 'published'); assert.equal(destination, platform);
  }
}));


const appSettings = { appId: '123456789', secret: 'USER-APP-SECRET', redirect: 'https://app.example/api/social/accounts/meta/callback', graphVersion: 'v27.0', loginConfigId: '' };
test('Meta app setup saves encrypted per-owner settings and never returns the secret', async () => fixture(async (db, base) => {
  assert.equal((await fetch(`${base}/settings`)).status, 401);
  assert.equal((await (await fetch(`${base}/settings`, { headers })).json()).ready, false);
  const saved = await fetch(`${base}/settings`, { headers, method: 'PUT', body: JSON.stringify(appSettings) });
  assert.equal(saved.status, 200);
  const result = await saved.json();
  assert.equal(result.ready, true); assert.equal(result.secretSaved, true); assert.equal(result.secret, undefined);
  assert.doesNotMatch(JSON.stringify(result), /USER-APP-SECRET/);
  const row = (await db.from('social_meta_configs').select('*').eq('owner_uid', 'alice').single()).data;
  assert.doesNotMatch(row.payload_enc, /USER-APP-SECRET/);
  assert.equal((await loadMetaSettings(db, 'alice'))?.secret, 'USER-APP-SECRET');
  assert.equal((await loadMetaSettings(db, 'bob')), undefined);
  const bob = await (await fetch(`${base}/settings`, { headers: { Authorization: 'Bearer bob' } })).json();
  assert.equal(bob.ready, false); assert.equal(bob.appId, '');
  const edit = await fetch(`${base}/settings`, { headers, method: 'PUT', body: JSON.stringify({ ...appSettings, secret: '', graphVersion: 'v26.0' }) });
  assert.equal(edit.status, 200); assert.equal((await loadMetaSettings(db, 'alice'))?.secret, 'USER-APP-SECRET');
  const restart = new LocalSocialStore(path.dirname(db.mediaRoot));
  try { assert.equal((await loadMetaSettings(restart, 'alice'))?.appId, appSettings.appId); } finally { restart.close(); }
}));

test('Meta setup validates callbacks and requires a new secret when changing apps', () => {
  assert.throws(() => validateMetaSettings({ ...appSettings, redirect: 'http://example.com/api/social/accounts/meta/callback' }), /HTTPS/);
  assert.throws(() => validateMetaSettings({ ...appSettings, redirect: 'https://example.com/wrong' }), /Callback URL/);
  assert.throws(() => validateMetaSettings({ ...appSettings, appId: '987', secret: '' }, appSettings), /new Meta App ID/);
  assert.equal(validateMetaSettings({ ...appSettings, secret: '' }, appSettings).secret, appSettings.secret);
});

test('saved setup connects multiple accounts without Meta env vars and binds each connection to its original app', async () => fixture(async (db, base, _discoveries, snapshots) => {
  const keys = ['SOCIAL_META_APP_ID', 'SOCIAL_META_APP_SECRET', 'SOCIAL_META_REDIRECT_URI', 'SOCIAL_META_GRAPH_VERSION'];
  const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  keys.forEach(key => delete process.env[key]);
  try {
    assert.equal((await fetch(`${base}/settings`, { headers, method: 'PUT', body: JSON.stringify(appSettings) })).status, 200);
    const first = await start(base);
    const loginUrl = await (await fetch(`${base}/start?platform=instagram`, { headers })).json();
    assert.equal(new URL(loginUrl.url).searchParams.get('client_id'), appSettings.appId);
    // Updating saved setup must not alter an OAuth exchange already in progress.
    await fetch(`${base}/settings`, { headers, method: 'PUT', body: JSON.stringify({ ...appSettings, appId: '987654321', secret: 'SECOND-APP-SECRET' }) });
    const redirected = await callback(base, first.state, first.cookie);
    const id = new URL(redirected.headers.get('location')!, 'https://app.example').searchParams.get('session')!;
    assert.ok(id); assert.equal(snapshots[0].appId, appSettings.appId);
    const connected = await fetch(`${base}/sessions/${id}`, { headers, method: 'POST', body: JSON.stringify({ account_ids: ['123', '456'] }) });
    assert.equal(connected.status, 200); assert.doesNotMatch(await connected.text(), /USER-APP-SECRET|PAGE-SECRET|settings/);
    const rows = (await db.from('social_accounts').select('*').eq('owner_uid', 'alice')).data;
    assert.equal(rows.length, 2);
    for (const row of rows) {
      const stored = JSON.parse(decryptSocialToken(row.token_enc, 'alice'));
      assert.equal(stored.settings.appId, appSettings.appId);
      assert.equal(stored.settings.secret, appSettings.secret);
    }
    const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'Title', caption: 'Caption', account_ids: [rows[0].id] }).select('*').single()).data;
    await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id });
    let receivedSettings: any;
    const result = await runSocialWorker(db, telegramCall, async () => ({ status: 'approved' } as any), publishYoutubeVideo, youtubeAccessToken, fetch, async (token, _id, post) => {
      assert.equal(token, 'PAGE-SECRET'); receivedSettings = post.settings; return { id: '123_789', url: 'https://www.facebook.com/123_789' };
    });
    assert.equal(result.status, 'published'); assert.equal(receivedSettings.appId, appSettings.appId);
    let proof = '';
    await publishFacebookPost('PAGE-SECRET', '123', { title: 'T', caption: 'C', settings: receivedSettings }, (async (url: any) => { proof = new URL(url).searchParams.get('appsecret_proof')!; assert.match(String(url), /v27\.0/); return json({ id: '123_789' }); }) as typeof fetch);
    assert.equal(proof, createHmac('sha256', appSettings.secret).update('PAGE-SECRET').digest('hex'));
  } finally {
    for (const key of keys) { if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]; }
  }
}));


test('concurrent Meta discoveries use each saved app without sharing secrets or API versions', async () => {
  const configs = [appSettings, { ...appSettings, appId: '987654321', secret: 'OTHER-APP-SECRET', graphVersion: 'v26.0' }];
  await Promise.all(configs.map(async settings => {
    let exchanged = 0;
    const fetcher = (async (url: any) => {
      const parsed = new URL(url);
      assert.ok(parsed.pathname.startsWith(`/${settings.graphVersion}/`));
      if (parsed.pathname.endsWith('/oauth/access_token')) {
        assert.equal(parsed.searchParams.get('client_id'), settings.appId);
        assert.equal(parsed.searchParams.get('client_secret'), settings.secret);
        exchanged++; return json({ access_token: `USER-${settings.appId}` });
      }
      assert.equal(parsed.searchParams.get('appsecret_proof'), createHmac('sha256', settings.secret).update(`USER-${settings.appId}`).digest('hex'));
      if (parsed.pathname.endsWith('/me/permissions')) return json({ data: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].map(permission => ({ permission, status: 'granted' })) });
      return json({ data: [{ id: settings.appId, name: 'Page', access_token: 'PAGE', tasks: ['CREATE_CONTENT'] }] });
    }) as typeof fetch;
    assert.equal((await discoverMetaAccounts('CODE', 'facebook', fetcher, settings))[0].external_id, settings.appId);
    assert.equal(exchanged, 2);
  }));
});


test('Meta app verification checks the app identity and returns no app access token', async () => {
  let calls = 0;
  const result = await verifyMetaApp(appSettings, (async (url: any, init: any) => {
    calls++;
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/oauth/access_token')) {
      assert.equal(parsed.searchParams.get('grant_type'), 'client_credentials');
      assert.equal(parsed.searchParams.get('client_id'), appSettings.appId);
      return json({ access_token: 'APP-ACCESS-SECRET' });
    }
    assert.equal(init.headers.Authorization, 'Bearer APP-ACCESS-SECRET');
    assert.equal(parsed.searchParams.get('fields'), 'id,name');
    return json({ id: appSettings.appId, name: 'My Meta App' });
  }) as typeof fetch);
  assert.equal(calls, 2); assert.deepEqual(result, { id: appSettings.appId, name: 'My Meta App' });
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
});

test('invalid app credentials show dashboard guidance without exposing provider responses', async () => {
  await assert.rejects(verifyMetaApp(appSettings, (async () => json({ error: { code: 101, message: 'invalid application APP-SECRET' } }, 400)) as typeof fetch), (e: MetaFailure) => /App settings > Basic/.test(e.message) && !e.message.includes('APP-SECRET'));
  await assert.rejects(verifyMetaApp(appSettings, (async (url: any) => String(url).includes('/oauth/access_token') ? json({ access_token: 'SECRET' }) : json({ id: 'wrong', name: 'Wrong app' })) as typeof fetch), /could not be verified/);
  await assert.rejects(verifyMetaApp(appSettings, (async () => { throw new Error('network SECRET'); }) as typeof fetch), (e: MetaFailure) => /interrupted/.test(e.message) && !e.message.includes('SECRET'));
});

test('failed app verification does not overwrite saved settings or start a login session', async () => fixture(async (db, base) => {
  const saved = await fetch(`${base}/settings`, { headers, method: 'PUT', body: JSON.stringify(appSettings) });
  assert.equal(saved.status, 200);
  const invalid = { ...appSettings, appId: '17841475377153485', secret: 'WRONG-SECRET' };
  const rejected = await fetch(`${base}/settings`, { headers, method: 'PUT', body: JSON.stringify(invalid) });
  assert.equal(rejected.status, 400); assert.equal((await loadMetaSettings(db, 'alice'))?.appId, appSettings.appId);
  await db.from('social_meta_configs').update({ payload_enc: encryptSocialToken(JSON.stringify(invalid), 'alice') }).eq('owner_uid', 'alice');
  const login = await fetch(`${base}/start?platform=facebook`, { headers });
  assert.equal(login.status, 400);
  assert.equal((await db.from('social_oauth_sessions').select('*')).data.length, 0);
}, async settings => {
  if (settings.appId === '17841475377153485') throw new MetaFailure('Meta App ID or App Secret is incorrect. Use App settings > Basic.');
  return { id: settings.appId, name: 'Valid Meta App' };
}));


test('Instagram account IDs and access tokens are rejected as App ID/Secret before contacting Meta', async () => fixture(async (db, base) => {
  assert.throws(() => validateMetaSettings({ ...appSettings, appId: '17841400000000000' }), /Instagram account ID/);
  assert.throws(() => validateMetaSettings({ ...appSettings, secret: 'EAAU' + 'x'.repeat(200) }), /access token/);
  await db.from('social_meta_configs').insert({ id: 'alice', owner_uid: 'alice', payload_enc: encryptSocialToken(JSON.stringify({ ...appSettings, appId: '17841400000000000', secret: 'EAAUtoken' }), 'alice') });
  const login = await fetch(`${base}/start?platform=facebook`, { headers });
  assert.equal(login.status, 400); assert.match((await login.json()).error, /Saved Meta app setup is wrong/);
  assert.equal((await db.from('social_oauth_sessions').select('*')).data.length, 0);
}, async () => { throw new Error('verify must not be called'); }));

test('Account editing is owner-scoped and cannot alter verified IDs or tokens', async () => fixture(async (db, base) => {
  const row = (await db.from('social_accounts').insert({ owner_uid: 'alice', platform: 'facebook', external_id: '123', name: 'Old', token_enc: 'SECRET' }).select('*').single()).data;
  const url = `${base.replace(/\/meta$/, '')}/${row.id}`;
  const put = (body: any, auth = headers) => fetch(url, { method: 'PUT', headers: auth, body: JSON.stringify(body) });
  assert.equal((await put({ name: 'New' }, { ...headers, Authorization: 'Bearer bob' })).status, 400);
  assert.equal((await put({ name: 'New', external_id: '456' })).status, 400);
  assert.equal((await put({ name: ' ' })).status, 400);
  const response = await put({ name: 'My brand' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).token_enc, undefined);
  const saved = (await db.from('social_accounts').select('*').eq('id', row.id).single()).data;
  assert.equal(saved.name, 'My brand'); assert.equal(saved.external_id, '123'); assert.equal(saved.token_enc, 'SECRET');
}));

test('Reconnect keeps the original account identity and label and leaves other destinations untouched', async () => fixture(async (db, base) => {
  const old = (await db.from('social_accounts').insert({ owner_uid: 'alice', platform: 'facebook', external_id: '123', name: 'Custom brand', token_enc: 'OLD', active: false }).select('*').single()).data;
  const other = (await db.from('social_accounts').insert({ owner_uid: 'alice', platform: 'facebook', external_id: '456', name: 'Other', token_enc: 'UNCHANGED' }).select('*').single()).data;
  assert.equal((await fetch(`${base}/start?platform=instagram&reconnect_id=${old.id}`, { headers })).status, 400);
  assert.equal((await fetch(`${base}/start?platform=facebook&reconnect_id=${old.id}`, { headers: { Authorization: 'Bearer bob' } })).status, 400);
  const response = await fetch(`${base}/start?platform=facebook&reconnect_id=${old.id}`, { headers });
  assert.equal(response.status, 200);
  const state = new URL((await response.json()).url).searchParams.get('state')!;
  const cb = await callback(base, state, response.headers.get('set-cookie')!.split(';')[0]);
  const id = new URL(cb.headers.get('location')!, 'http://localhost').searchParams.get('session');
  const list = await (await fetch(`${base}/sessions/${id}`, { headers })).json();
  assert.equal(list.reconnect, true); assert.deepEqual(list.accounts.map((a: any) => a.external_id), ['123']);
  assert.equal((await fetch(`${base}/sessions/${id}`, { headers, method: 'POST', body: JSON.stringify({ account_ids: ['456'] }) })).status, 400);
  assert.equal((await fetch(`${base}/sessions/${id}`, { headers, method: 'POST', body: JSON.stringify({ account_ids: ['123'] }) })).status, 200);
  const saved = (await db.from('social_accounts').select('*').eq('id', old.id).single()).data;
  assert.equal(saved.name, 'Custom brand'); assert.equal(saved.active, true); assert.notEqual(saved.token_enc, 'OLD');
  assert.equal((await db.from('social_accounts').select('*').eq('id', other.id).single()).data.token_enc, 'UNCHANGED');
  assert.equal((await db.from('social_accounts').select('*').eq('owner_uid', 'alice')).data.length, 2);
}));

test('Reconnect with a different login fails without modifying the old connection', async () => fixture(async (db, base) => {
  const old = (await db.from('social_accounts').insert({ owner_uid: 'alice', platform: 'facebook', external_id: '999', name: 'Missing', token_enc: 'OLD' }).select('*').single()).data;
  const response = await fetch(`${base}/start?platform=facebook&reconnect_id=${old.id}`, { headers });
  const state = new URL((await response.json()).url).searchParams.get('state')!;
  const cb = await callback(base, state, response.headers.get('set-cookie')!.split(';')[0]);
  assert.match(cb.headers.get('location')!, /meta_error/);
  assert.equal((await db.from('social_accounts').select('*').eq('id', old.id).single()).data.token_enc, 'OLD');
}));


test('Meta application lookup failure does not falsely declare the secret incorrect', async () => {
  await assert.rejects(verifyMetaApp(appSettings, (async () => json({ error: { code: 101, message: 'Error validating application. Cannot get application info due to a system error.' } }, 400)) as typeof fetch), (e: MetaFailure) => e.providerCode === 101 && /does not confirm/.test(e.message) && /retry later/.test(e.message));
});

test('Deleting Meta setup clears only the signed-in owner configuration', async () => fixture(async (_db, base) => {
  const bob = { ...headers, Authorization: 'Bearer bob' };
  for (const auth of [headers, bob]) {
    assert.equal((await fetch(base + '/settings', { headers: auth, method: 'PUT', body: JSON.stringify(appSettings) })).status, 200);
  }
  assert.equal((await fetch(base + '/settings', { method: 'DELETE' })).status, 401);
  assert.equal((await fetch(base + '/settings', { headers, method: 'DELETE' })).status, 200);
  const settings = await (await fetch(base + '/settings', { headers })).json();
  assert.equal(settings.appId, '');
  assert.equal(settings.secretSaved, false);
  assert.equal((await (await fetch(base + '/settings', { headers: bob })).json()).appId, appSettings.appId);
}));
