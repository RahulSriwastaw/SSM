import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { decryptSocialToken, encryptSocialToken, signSocialState, socialEncryptionReady, verifySocialState } from './socialCrypto.js';
import { loadMetaSettings, saveMetaSettings, publicMetaSettings, metaCredentialProblem } from './socialMetaSettings.js';
import { discoverMetaAccounts, discoverMetaTokenAccounts, isMetaPlatform, metaAuthUrl, verifyMetaApp, MetaFailure, type MetaAccountChoice } from './socialMeta.js';

const COOKIE = 'social_meta_state';
const COOKIE_PATH = '/api/social/accounts/meta';
const COOKIE_OPTIONS = { httpOnly: true, sameSite: 'lax' as const, path: COOKIE_PATH };
const safeFields = 'id,platform,name,external_id,username,active';
const owner = (res: any) => res.locals.user.uid as string;
const equal = (a: string, b: string) => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
function cookieValue(header: string | undefined) {
  const pair = header?.split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`));
  try { return pair ? decodeURIComponent(pair.slice(COOKIE.length + 1)) : ''; } catch { return ''; }
}
const sessionId = (value: unknown) => { if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) throw new MetaFailure('Invalid connection session. Start sign-in again.'); return value; };

export function registerMetaRoutes(app: Express, auth: RequestHandler[], db: any, discover = discoverMetaAccounts, verify = verifyMetaApp, discoverToken = discoverMetaTokenAccounts) {
  app.post('/api/social/accounts/meta/token', ...auth, async (req, res) => {
    try {
      if (!db || !socialEncryptionReady()) throw new MetaFailure('Secure account storage is not ready. Refresh the workspace after setup.');
      const requested = Array.isArray(req.body?.platforms) ? req.body.platforms.filter(isMetaPlatform) : ['facebook', 'instagram'];
      if (!requested.length) throw new MetaFailure('Choose Facebook, Instagram or both.');
      const found = await discoverToken(req.body?.token);
      const uid = owner(res), connected: any[] = [];
      for (const platform of requested as ('facebook' | 'instagram')[]) {
        for (const account of found[platform]) {
          const previous = await db.from('social_accounts').select('id,name').eq('owner_uid', uid).eq('platform', platform).eq('external_id', account.external_id);
          if (previous.error) throw new MetaFailure('Could not load existing accounts. Try again.');
          // Stored like legacy Meta connections: the bare token, encrypted and owner-bound.
          const result = await db.from('social_accounts').upsert({ owner_uid: uid, platform, external_id: account.external_id, name: previous.data?.[0]?.name || account.name, username: account.username, token_enc: encryptSocialToken(account.token, uid), active: true }, { onConflict: 'owner_uid,platform,external_id' }).select(safeFields).single();
          if (result.error) throw new MetaFailure('Could not save every account. Existing connections are preserved; retry.');
          connected.push(result.data);
        }
      }
      const missingInstagram = requested.includes('instagram') && !found.instagram.length;
      res.set('Cache-Control', 'no-store');
      res.json({ accounts: connected, warning: missingInstagram ? 'No Instagram Business/Creator account is linked to this Page, so only Facebook was connected. Link Instagram to the Page in Meta Business Suite, then connect the token again.' : null });
    } catch (e) { res.status(400).json({ error: e instanceof MetaFailure ? e.message : 'Could not connect with this token. Check it in Access Token Debugger and try again.' }); }
  });
  async function session(id: string, uid: string, status: string) {
    if (!db) throw new MetaFailure('Social account storage is not configured.');
    const result = await db.from('social_oauth_sessions').select('*').eq('id', id).eq('owner_uid', uid).eq('status', status).single();
    if (result.error || !result.data || Date.parse(result.data.expires_at) <= Date.now()) throw new MetaFailure('Connection session expired or already used. Start sign-in again.');
    return result.data;
  }
  app.get('/api/social/accounts/meta/settings', ...auth, async (_req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(publicMetaSettings(await loadMetaSettings(db, owner(res))));
    } catch (e) { res.status(400).json({ error: e instanceof MetaFailure ? e.message : 'Could not load Meta app settings.' }); }
  });
  app.delete('/api/social/accounts/meta/settings', ...auth, async (_req, res) => {
    try {
      const result = await db.from('social_meta_configs').delete().eq('owner_uid', owner(res));
      if (result.error) throw new Error();
      res.json(publicMetaSettings(undefined));
    } catch { res.status(400).json({ error: 'Could not delete saved Meta setup. Try again.' }); }
  });
  app.put('/api/social/accounts/meta/settings', ...auth, async (req, res) => {
    try {
      if (!db || !socialEncryptionReady()) throw new MetaFailure('Secure account storage is not ready. Refresh the workspace after setup.');
      const settings = await saveMetaSettings(db, owner(res), req.body, verify);
      res.set('Cache-Control', 'no-store');
      res.json(publicMetaSettings(settings));
    } catch (e) { res.status(400).json({ error: e instanceof MetaFailure ? e.message : 'Could not save Meta app settings.' }); }
  });
  app.get('/api/social/accounts/meta/start', ...auth, async (req, res) => {
    try {
      const platform = req.query.platform;
      if (!isMetaPlatform(platform)) throw new MetaFailure('Choose Facebook or Instagram.');
      if (!db || !socialEncryptionReady()) throw new MetaFailure('Configure social account storage and encryption first.');
      const nonce = randomUUID(), uid = owner(res), expires = Date.now() + 600000;
      const state = signSocialState({ uid, nonce, provider: 'meta', platform, expires });
      let reconnect: { id: string; external_id: string } | undefined;
      if (req.query.reconnect_id !== undefined) {
        const target = await db.from('social_accounts').select('id,external_id').eq('id', sessionId(req.query.reconnect_id)).eq('owner_uid', uid).eq('platform', platform).single();
        if (target.error || !target.data) throw new MetaFailure('Account not found. Refresh your accounts.');
        reconnect = target.data;
      }
      const settings = await loadMetaSettings(db, uid);
      const problem = settings && metaCredentialProblem(settings.appId, settings.secret);
      if (problem) throw new MetaFailure(`Saved Meta app setup is wrong: ${problem} Then save it in Accounts > Edit Meta app setup.`);
      if (settings && !settings.verifiedAt) await verify(settings);
      const url = metaAuthUrl(state, platform, settings);
      const stored = await db.from('social_oauth_sessions').insert({ id: nonce, owner_uid: uid, platform, status: 'started', payload_enc: encryptSocialToken(JSON.stringify({ settings, reconnect }), uid), expires_at: new Date(expires).toISOString() }).select('id').single();
      if (stored.error) throw new MetaFailure('Could not save the connection session. Check social database setup.');
      res.set('Cache-Control', 'no-store');
      res.cookie(COOKIE, state, { ...COOKIE_OPTIONS, secure: (settings?.redirect ?? process.env.SOCIAL_META_REDIRECT_URI)?.startsWith('https:') ?? false, maxAge: 600000 });
      res.json({ url });
    } catch (e) { res.status(400).json({ error: e instanceof MetaFailure ? e.message : 'Could not start Meta sign-in. Check the server configuration.' }); }
  });
  app.get('/api/social/accounts/meta/callback', async (req, res) => {
    res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer');
    let id: string | null = null, uid: string | null = null, exchanging = false;
    try {
      const raw = typeof req.query.state === 'string' ? req.query.state : '';
      if (!raw || !equal(raw, cookieValue(req.headers.cookie))) throw new MetaFailure('Sign-in browser did not match. Start the connection again in this browser.');
      res.clearCookie(COOKIE, COOKIE_OPTIONS);
      const state = verifySocialState(raw);
      if (!state || state.provider !== 'meta' || !isMetaPlatform(state.platform) || typeof state.uid !== 'string') throw new MetaFailure('Meta sign-in expired. Start the connection again.');
      id = sessionId(state.nonce); uid = state.uid;
      const started = await session(id, uid, 'started');
      const context = started.payload_enc ? JSON.parse(decryptSocialToken(started.payload_enc, uid)) : {};
      const { settings, reconnect } = context;
      // Atomic status transition makes callback replay fail, including across server processes.
      const locked = await db.from('social_oauth_sessions').update({ status: 'exchanging' }).eq('id', id).eq('owner_uid', uid).eq('status', 'started').select('id').single();
      if (locked.error) throw new MetaFailure('This sign-in link has already been used. Start again.');
      exchanging = true;
      if (req.query.error) throw new MetaFailure('Meta sign-in was cancelled or permissions were declined.');
      if (typeof req.query.code !== 'string' || !req.query.code) throw new MetaFailure('Meta did not return a sign-in code. Try again.');
      const discovered = await discover(req.query.code, state.platform, undefined, settings);
      const accounts = reconnect ? discovered.filter(a => a.external_id === reconnect.external_id) : discovered;
      if (reconnect && !accounts.length) throw new MetaFailure('The original account was not available in this login. Sign in with access to that Page/account and grant its permissions, or use Add account for a different destination.');
      const result = await db.from('social_oauth_sessions').update({ status: 'choosing', payload_enc: encryptSocialToken(JSON.stringify({ accounts, settings, reconnect }), uid), expires_at: new Date(Date.now() + 600000).toISOString() }).eq('id', id).eq('owner_uid', uid).eq('status', 'exchanging').select('id').single();
      if (result.error) throw new MetaFailure('Could not save available accounts. Start sign-in again.');
      res.redirect(`/social-manager?social=meta_choose&session=${id}`);
    } catch (e) {
      if (exchanging && id && uid && db) await db.from('social_oauth_sessions').update({ status: 'failed', payload_enc: '' }).eq('id', id).eq('owner_uid', uid).eq('status', 'exchanging');
      const message = e instanceof MetaFailure ? e.message : 'Meta connection failed. Check the app configuration and try again.';
      res.redirect(`/social-manager?social=meta_error&message=${encodeURIComponent(message)}`);
    }
  });
  app.get('/api/social/accounts/meta/sessions/:id', ...auth, async (req, res) => {
    try {
      const row = await session(sessionId(req.params.id), owner(res), 'choosing');
      const payload = JSON.parse(decryptSocialToken(row.payload_enc, owner(res)));
      const accounts = (Array.isArray(payload) ? payload : payload.accounts) as MetaAccountChoice[];
      res.set('Cache-Control', 'no-store');
      res.json({ platform: row.platform, reconnect: !!payload.reconnect, accounts: accounts.map(({ external_id, name, username }) => ({ external_id, name, username })) });
    } catch (e) { res.status(400).json({ error: e instanceof MetaFailure ? e.message : 'Could not load accounts. Start sign-in again.' }); }
  });
  app.post('/api/social/accounts/meta/sessions/:id', ...auth, async (req, res) => {
    let id: string | null = null, uid: string | null = null, saving = false;
    try {
      id = sessionId(req.params.id); uid = owner(res);
      const row = await session(id, uid, 'choosing');
      const payload = JSON.parse(decryptSocialToken(row.payload_enc, uid));
      const accounts = (Array.isArray(payload) ? payload : payload.accounts) as MetaAccountChoice[];
      const settings = Array.isArray(payload) ? undefined : payload.settings;
      const ids = req.body?.account_ids;
      if (payload.reconnect && (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== payload.reconnect.external_id)) throw new MetaFailure('Select the original account to reconnect.');
      if (!Array.isArray(ids) || !ids.length || ids.length > 50 || ids.some(v => typeof v !== 'string' || !accounts.some(a => a.external_id === v))) throw new MetaFailure('Select up to 50 accounts from the available list.');
      const locked = await db.from('social_oauth_sessions').update({ status: 'saving' }).eq('id', id).eq('owner_uid', uid).eq('status', 'choosing').select('id').single();
      if (locked.error) throw new MetaFailure('This connection is already being saved. Refresh the workspace.');
      saving = true;
      const connected = [];
      for (const external_id of new Set<string>(ids)) {
        const account = accounts.find(a => a.external_id === external_id)!;
        const previous = await db.from('social_accounts').select('id,name').eq('owner_uid', uid).eq('platform', row.platform).eq('external_id', external_id);
        if (previous.error) throw new MetaFailure('Could not load existing accounts. Try again.');
        const result = await db.from('social_accounts').upsert({ owner_uid: uid, platform: row.platform, external_id, name: previous.data?.[0]?.name || account.name, username: account.username, token_enc: encryptSocialToken(settings ? JSON.stringify({ token: account.token, settings }) : account.token, uid), active: true }, { onConflict: 'owner_uid,platform,external_id' }).select(safeFields).single();
        if (result.error) throw new MetaFailure('Could not save every account. Check storage setup and retry; existing connections are preserved.');
        connected.push(result.data);
      }
      const finished = await db.from('social_oauth_sessions').update({ status: 'completed', payload_enc: '' }).eq('id', id).eq('owner_uid', uid).eq('status', 'saving').select('id').single();
      if (finished.error) throw new MetaFailure('Accounts were saved, but the sign-in session could not be closed. Refresh your workspace.');
      res.json({ accounts: connected });
    } catch (e) {
      if (saving && id && uid) await db.from('social_oauth_sessions').update({ status: 'choosing' }).eq('id', id).eq('owner_uid', uid).eq('status', 'saving');
      res.status(400).json({ error: e instanceof MetaFailure ? e.message : 'Could not save Meta accounts. Start sign-in again.' });
    }
  });
}
