import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalSocialStore } from '../backend/socialLocalStore';
import { decryptSocialToken, encryptSocialToken } from '../backend/socialCrypto';
import express from 'express';
import { createServer } from 'node:http';
import { registerMetaRoutes } from '../backend/socialMetaRoutes';
import { DiscordFailure, parseDiscordWebhook, publishDiscordPost, verifyDiscordWebhook } from '../backend/socialDiscord';
import { exchangeLinkedInCode, linkedinAuthUrl, linkedinProfile, LinkedInFailure, publishLinkedInPost } from '../backend/socialLinkedIn';
import { runSocialWorker } from '../backend/socialWorker';
import { telegramCall } from '../backend/socialTelegram';
import { publishYoutubeVideo, youtubeAccessToken } from '../backend/socialYoutube';
import { discoverMetaTokenAccounts, publishFacebookPost, publishInstagramReel } from '../backend/socialMeta';
import { emptySocialDraft, sanitizeSocialPlan, socialCaptionLimit, socialPlanPrompt, validateSocialPublish, type SocialAccount } from '../services/socialMedia';

process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
process.env.SOCIAL_LINKEDIN_CLIENT_ID = 'LI-CLIENT';
process.env.SOCIAL_LINKEDIN_CLIENT_SECRET = 'LI-SECRET';
process.env.SOCIAL_LINKEDIN_REDIRECT_URI = 'http://localhost:3001/api/social/accounts/linkedin/callback';
const json = (body: any, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const hook = `https://discord.com/api/webhooks/123456789012345678/${'T'.repeat(68)}`;

test('Discord webhooks are validated and normalized; other URLs are rejected', () => {
  assert.equal(parseDiscordWebhook(` ${hook.replace('discord.com', 'discordapp.com')} `).url, hook);
  for (const bad of ['', 'https://evil.example/api/webhooks/1/abc', `${hook}?thread_id=1`, `http://discord.com/api/webhooks/123456789012345678/${'T'.repeat(68)}`]) assert.throws(() => parseDiscordWebhook(bad), DiscordFailure);
});

test('Discord verification reads the webhook without posting, and publishing returns a channel link', async () => {
  const calls: { url: string; method: string; body: any }[] = [];
  const fetcher = (async (url: any, init: any) => {
    calls.push({ url: String(url), method: init.method, body: init.body });
    return init.method === 'GET' ? json({ id: '123456789012345678', name: 'Announcements', channel_id: '55', guild_id: '99' }) : json({ id: '777', channel_id: '55' });
  }) as typeof fetch;
  const verified = await verifyDiscordWebhook(hook, fetcher);
  assert.deepEqual({ id: verified.external_id, name: verified.name, guild: verified.guild_id }, { id: '123456789012345678', name: 'Announcements', guild: '99' });
  assert.equal(calls.length, 1); assert.equal(calls[0].method, 'GET');
  const text = await publishDiscordPost(verified, { caption: 'Hello @everyone' }, fetcher);
  assert.equal(text.url, 'https://discord.com/channels/99/55/777');
  assert.match(calls[1].url, /\?wait=true$/);
  assert.deepEqual(JSON.parse(calls[1].body).allowed_mentions, { parse: [] });
  await publishDiscordPost(verified, { caption: 'Video', bytes: Buffer.from('0000ftyp') }, fetcher);
  assert.ok(calls[2].body instanceof FormData);
});

test('Discord failures: deleted webhook is a rejection, 5xx and lost receipts are uncertain', async () => {
  const credential = { url: hook, guild_id: '1', channel_id: '2' };
  await assert.rejects(publishDiscordPost(credential, { caption: 'x' }, (async () => json({ message: 'Unknown Webhook' }, 404)) as typeof fetch), (e: DiscordFailure) => !e.uncertain && /deleted/.test(e.message));
  await assert.rejects(publishDiscordPost(credential, { caption: 'x', bytes: Buffer.from('v') }, (async () => json({}, 413)) as typeof fetch), (e: DiscordFailure) => !e.uncertain && /10 MB/.test(e.message));
  await assert.rejects(publishDiscordPost(credential, { caption: 'x' }, (async () => json({}, 502)) as typeof fetch), (e: DiscordFailure) => e.uncertain);
  await assert.rejects(publishDiscordPost(credential, { caption: 'x' }, (async () => { throw new Error('reset'); }) as typeof fetch), (e: DiscordFailure) => e.uncertain && !e.message.includes(hook));
});

test('LinkedIn sign-in asks only for profile + posting scopes and requires posting permission', async () => {
  const url = new URL(linkedinAuthUrl('STATE'));
  assert.equal(url.hostname, 'www.linkedin.com');
  assert.equal(url.searchParams.get('scope'), 'openid profile w_member_social');
  assert.equal(url.searchParams.get('client_secret'), null);
  await assert.rejects(exchangeLinkedInCode('code', (async () => json({ access_token: 'T', scope: 'openid,profile', expires_in: 100 })) as typeof fetch), /posting permission/);
  const granted = await exchangeLinkedInCode('code', (async () => json({ access_token: 'T', scope: 'openid,profile,w_member_social', expires_in: 5184000 })) as typeof fetch);
  assert.equal(granted.token, 'T'); assert.ok(Date.parse(granted.expires_at) > Date.now() + 59 * 86400000);
  assert.deepEqual(await linkedinProfile('T', (async () => json({ sub: 'abc123', name: 'Rahul S' })) as typeof fetch), { external_id: 'abc123', name: 'Rahul S', username: null });
});

test('LinkedIn publishes text, uploads video parts before posting, and treats lost receipts as uncertain', async () => {
  const seen: string[] = [];
  const fetcher = (async (url: any, init: any) => {
    const u = String(url); seen.push(`${init.method} ${u.replace(/\?.*/, '')}${u.includes('action=') ? '?' + new URL(u).searchParams.get('action') : ''}`);
    if (u.includes('initializeUpload')) return json({ value: { video: 'urn:li:video:9', uploadToken: '', uploadInstructions: [{ uploadUrl: 'https://www.linkedin.com/dms-uploads/x', firstByte: 0, lastByte: 7 }] } });
    if (u.includes('dms-uploads')) return new Response(null, { status: 200, headers: { etag: 'E1' } });
    if (u.includes('finalizeUpload')) return new Response(null, { status: 200 });
    assert.equal(init.headers['LinkedIn-Version'].length, 6);
    const body = JSON.parse(init.body); assert.equal(body.author, 'urn:li:person:abc123');
    return new Response(null, { status: 201, headers: { 'x-restli-id': body.content ? 'urn:li:ugcPost:2' : 'urn:li:share:1' } });
  }) as typeof fetch;
  const credential = { token: 'T', expires_at: new Date(Date.now() + 86400000).toISOString() };
  assert.equal((await publishLinkedInPost(credential, 'abc123', { title: 't', caption: 'Hello' }, fetcher)).url, 'https://www.linkedin.com/feed/update/urn:li:share:1/');
  seen.length = 0;
  assert.equal((await publishLinkedInPost(credential, 'abc123', { title: 't', caption: 'Video', bytes: Buffer.from('0000ftyp') }, fetcher)).id, 'urn:li:ugcPost:2');
  assert.deepEqual(seen.map(s => s.split(' ')[0]), ['POST', 'PUT', 'POST', 'POST']);
  await assert.rejects(publishLinkedInPost({ token: 'T', expires_at: '2020-01-01T00:00:00Z' }, 'abc123', { title: 't', caption: 'x' }, fetcher), /expired/);
  await assert.rejects(publishLinkedInPost(credential, 'abc123', { title: 't', caption: 'x' }, (async () => new Response(null, { status: 201 })) as typeof fetch), (e: LinkedInFailure) => e.uncertain);
  await assert.rejects(publishLinkedInPost(credential, 'abc123', { title: 't', caption: 'x' }, (async () => new Response(null, { status: 401 })) as typeof fetch), (e: LinkedInFailure) => !e.uncertain && /Reconnect/.test(e.message));
});

test('caption limits follow the strictest selected platform', () => {
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const accounts: SocialAccount[] = [{ id: ids[0], platform: 'discord', name: 'D', external_id: '1', username: null, active: true }, { id: ids[1], platform: 'linkedin', name: 'L', external_id: 'abc', username: null, active: true }];
  const draft = { ...emptySocialDraft(), title: 'T', caption: 'a'.repeat(2001), account_ids: ids };
  assert.throws(() => validateSocialPublish(draft, accounts), /2,000/);
  assert.throws(() => validateSocialPublish({ ...draft, caption: 'a'.repeat(3001), account_ids: [ids[1]] }, accounts), /3,000/);
  assert.doesNotThrow(() => validateSocialPublish({ ...draft, caption: 'Text only' }, accounts));
  assert.equal(socialCaptionLimit(['telegram', 'linkedin'], true), 1024);
  assert.equal(socialCaptionLimit(['discord', 'linkedin'], false), 2000);
  assert.equal(socialCaptionLimit([], false), 4096);
  assert.equal(sanitizeSocialPlan({ action: 'connect', connect_platform: 'discord' }, draft, accounts).connect_platform, 'discord');
  assert.equal(sanitizeSocialPlan({ action: 'connect', connect_platform: 'linkedin' }, draft, accounts).connect_platform, 'linkedin');
  assert.match(socialPlanPrompt('sabhi accounts par bhejo', draft, accounts, '2026-11-29T10:00:00Z', 'Asia/Kolkata'), /select every matching supplied active account/);
});

test('a Page token connects that Page and its Instagram; a user token connects only Pages it can publish to', async () => {
  const token = 'EAA' + 'x'.repeat(60);
  const pageToken = (async (url: any) => {
    const u = new URL(String(url));
    assert.equal(u.searchParams.get('access_token'), null);
    if (u.pathname.endsWith('/me/accounts')) return json({ error: { code: 100, message: 'nonexisting field (accounts) on node type (Page)' } }, 400);
    return json({ id: '1365726213301850', name: 'Test Factory', instagram_business_account: { id: '17841400000000001', username: 'testfactory' } });
  }) as typeof fetch;
  const page = await discoverMetaTokenAccounts(token, pageToken);
  assert.deepEqual(page.facebook.map(a => [a.external_id, a.name, a.token]), [['1365726213301850', 'Test Factory', token]]);
  assert.deepEqual(page.instagram.map(a => [a.external_id, a.username]), [['17841400000000001', 'testfactory']]);
  const userToken = (async () => json({ data: [
    { id: '11', name: 'Can post', access_token: 'EAAPAGE1', tasks: ['CREATE_CONTENT'] },
    { id: '22', name: 'Analyst only', access_token: 'EAAPAGE2', tasks: ['ANALYZE'] },
  ] })) as typeof fetch;
  const user = await discoverMetaTokenAccounts(token, userToken);
  assert.deepEqual(user.facebook.map(a => [a.external_id, a.token]), [['11', 'EAAPAGE1']]); assert.equal(user.instagram.length, 0);
  await assert.rejects(discoverMetaTokenAccounts('not-a-token', pageToken), /starts with EAA/);
  await assert.rejects(discoverMetaTokenAccounts(token, (async () => json({ error: { code: 190 } }, 400)) as typeof fetch), /expired or was revoked/);
});

test('token connect route saves encrypted Page and Instagram accounts without returning the token', async () => {
  const db = new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-token-test-')));
  const app = express(); app.use(express.json());
  registerMetaRoutes(app, [(req, res, next) => { res.locals.user = { uid: 'alice' }; next(); }], db, undefined, undefined, async () => ({
    facebook: [{ external_id: '123', name: 'Test Factory', username: null, token: 'EAAPAGE-SECRET' }], instagram: [],
  }));
  const server = createServer(app); await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/social/accounts/meta/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'EAA' + 'x'.repeat(60), platforms: ['facebook', 'instagram'] }) });
    const body = await response.json(), text = JSON.stringify(body);
    assert.equal(response.status, 200); assert.equal(body.accounts.length, 1); assert.match(body.warning, /No Instagram/);
    assert.doesNotMatch(text, /PAGE-SECRET/);
    const saved = (await db.from('social_accounts').select('*').eq('platform', 'facebook').single()).data;
    assert.equal(decryptSocialToken(saved.token_enc, 'alice'), 'EAAPAGE-SECRET'); assert.equal(saved.active, true);
  } finally { server.close(); db.close(); }
});

test('worker sends one post to several Discord and LinkedIn accounts through their own credentials', async () => {
  const db = new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-channels-test-')));
  try {
    const add = async (platform: string, external_id: string, credential: object) => (await db.from('social_accounts').insert({ owner_uid: 'alice', platform, external_id, name: `${platform}-${external_id}`, active: true, token_enc: encryptSocialToken(JSON.stringify(credential), 'alice') }).select('*').single()).data;
    const accounts = [await add('discord', '1', { url: hook, guild_id: '9', channel_id: '1' }), await add('discord', '2', { url: hook.replace('1234567890', '2234567890'), guild_id: '9', channel_id: '2' }), await add('linkedin', 'abc123', { token: 'LI', expires_at: new Date(Date.now() + 86400000).toISOString() })];
    const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), title: 'Update', caption: 'Hello everyone', account_ids: accounts.map(a => a.id), owner_uid: 'alice' }).select('*').single()).data;
    assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
    const sent: string[] = [];
    for (let i = 0; i < 3; i++) {
      const result = await runSocialWorker(db, telegramCall, async () => ({ status: 'approved' } as any), publishYoutubeVideo, youtubeAccessToken, fetch, publishFacebookPost, publishInstagramReel, {
        discord: async (credential, p) => { sent.push(`discord:${credential.channel_id}:${p.caption}`); return { id: '5', url: 'https://discord.com/channels/9/1/5' }; },
        linkedin: async (credential, member, p) => { sent.push(`linkedin:${member}:${credential.token}:${p.caption}`); return { id: 'urn:li:share:1', url: 'https://www.linkedin.com/feed/update/urn:li:share:1/' }; },
      });
      assert.equal(result.status, 'published');
    }
    assert.deepEqual(sent.sort(), ['discord:1:Hello everyone', 'discord:2:Hello everyone', 'linkedin:abc123:LI:Hello everyone']);
    assert.equal((await runSocialWorker(db)).processed, 0);
  } finally { db.close(); }
});
