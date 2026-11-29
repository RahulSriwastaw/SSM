import { createHmac } from 'node:crypto';

export interface MetaSettings { appId: string; secret: string; redirect: string; graphVersion?: string; loginConfigId?: string; appName?: string; verifiedAt?: string }
export type MetaPlatform = 'facebook' | 'instagram';
export interface MetaAccountChoice { external_id: string; name: string; username: string | null; token: string }
export class MetaFailure extends Error {
  constructor(message: string, public uncertain = false, public providerCode?: number) { super(message); }
}
export const isMetaPlatform = (value: unknown): value is MetaPlatform => value === 'facebook' || value === 'instagram';
const scopes = (platform: MetaPlatform) => platform === 'facebook'
  ? ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts']
  : ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish'];
function version(settings?: MetaSettings) {
  const value = settings?.graphVersion || process.env.SOCIAL_META_GRAPH_VERSION || 'v27.0';
  if (!/^v\d+\.0$/.test(value)) throw new MetaFailure('Graph API version must look like v27.0.');
  return value;
}
export function metaOAuthReady() {
  return !!(process.env.SOCIAL_META_APP_ID && process.env.SOCIAL_META_APP_SECRET && process.env.SOCIAL_META_REDIRECT_URI);
}
function config(settings?: MetaSettings): MetaSettings {
  if (settings) return settings;
  if (!metaOAuthReady()) throw new MetaFailure('Open Accounts > Meta app setup, save your App ID and App Secret, then connect Facebook or Instagram.');
  const redirect = new URL(process.env.SOCIAL_META_REDIRECT_URI!);
  if (redirect.protocol !== 'https:' && !(redirect.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(redirect.hostname))) throw new MetaFailure('Meta callback must use HTTPS (localhost HTTP is allowed for development).');
  return { appId: process.env.SOCIAL_META_APP_ID!, secret: process.env.SOCIAL_META_APP_SECRET!, redirect: redirect.href, graphVersion: process.env.SOCIAL_META_GRAPH_VERSION || 'v27.0', loginConfigId: process.env.SOCIAL_META_LOGIN_CONFIG_ID || '' };
}
export function metaAuthUrl(state: string, platform: MetaPlatform, settings?: MetaSettings) {
  const resolved = config(settings);
  const { appId, redirect } = resolved;
  const query = new URLSearchParams({ client_id: appId, redirect_uri: redirect, response_type: 'code', state, scope: scopes(platform).join(','), auth_type: 'rerequest' });
  if (resolved.loginConfigId) query.set('config_id', resolved.loginConfigId);
  return `https://www.facebook.com/${version(resolved)}/dialog/oauth?${query}`;
}
// Provider bodies and token-bearing URLs must never be returned to the browser or logs.
// Only Meta's human-readable reason is shown, shortened and with anything token-like removed.
function metaReason(result: any) {
  const raw = result?.error?.error_user_msg || result?.error?.message || result?.debug_info?.message;
  if (typeof raw !== 'string' || !raw.trim()) return '.';
  const clean = raw.replace(/EAA[A-Za-z0-9]+|IG[A-Za-z0-9]{20,}|access_token=[^&\s]+|https?:\/\/\S+/g, '…').replace(/\s+/g, ' ').trim().slice(0, 160);
  return `: ${clean}${/[.!?]$/.test(clean) ? '' : '.'}`;
}
async function request(url: string, init: RequestInit, fetcher: typeof fetch, couldPublish = false) {
  let response: Response;
  // Video bodies can be up to 1 GB (streamed from disk), so they get a long timeout.
  try { response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(init.body instanceof FormData ? 1800000 : init.body instanceof Uint8Array ? 600000 : 15000) }); }
  catch { throw new MetaFailure('Meta connection interrupted. Try again or reconnect the account.', couldPublish); }
  let result: any;
  try { result = await response.json(); }
  catch { throw new MetaFailure('Meta returned an unreadable response.', couldPublish); }
  if (!response.ok || result?.error) {
    const code = typeof result?.error?.code === 'number' ? result.error.code : undefined;
    if (code === 190 || response.status === 401) throw new MetaFailure('Meta authorization expired or was revoked. Reconnect this account.', false, code);
    if (code === 10 || code === 200 || response.status === 403) throw new MetaFailure('Meta permission is missing. Check app permissions and Page access, then reconnect.', false, code);
    const endpoint = new URL(url).pathname;
    const errorId = code === undefined ? `HTTP ${response.status}` : `code ${code}`;
    let operation = 'the publishing request';
    if (endpoint.endsWith('/oauth/access_token')) {
      if (/invalid client secret|invalid app secret/i.test(String(result?.error?.message))) {
        throw new MetaFailure(`Meta rejected the app secret (${errorId}). Enter the secret from the same app in Accounts > Edit Meta app setup.`, false, code);
      }
      operation = 'the token request';
    } else if (endpoint.endsWith('/me/accounts')) operation = 'the Page list request';
    else if (endpoint.endsWith('/me/permissions')) operation = 'the permission check';
    else if (new URL(url).searchParams.get('fields') === 'id,name') operation = 'the app identity check';
    else if (new URL(url).hostname === 'rupload.facebook.com') operation = 'the Instagram video upload';
    else if (endpoint.endsWith('/media_publish')) operation = 'the Instagram publish request';
    else if (endpoint.endsWith('/media')) operation = 'the Instagram Reel setup';
    else if (endpoint.endsWith('/videos')) operation = 'the Facebook video upload';
    else if (endpoint.endsWith('/feed')) operation = 'the Facebook post';
    throw new MetaFailure(`Meta rejected ${operation} (${errorId})${metaReason(result)}`, couldPublish && response.status >= 500, code);
  }
  return result;
}
function graphClient(settings?: MetaSettings) {
  return (path: string, token: string, params: Record<string, string> = {}, host = 'graph.facebook.com') => {
    const url = new URL(`https://${host}/${version(settings)}/${path}`);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    const secret = settings ? settings.secret : process.env.SOCIAL_META_APP_SECRET;
    if (secret) url.searchParams.set('appsecret_proof', createHmac('sha256', secret).update(token).digest('hex'));
    return url.href;
  };
}
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const numericId = (id: string) => { if (!/^\d+$/.test(id)) throw new MetaFailure('Invalid Meta account or media ID.'); return id; };
async function tokenRequest(params: Record<string, string>, fetcher: typeof fetch, settings?: MetaSettings) {
  const url = new URL(`https://graph.facebook.com/${version(settings)}/oauth/access_token`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const result = await request(url.href, { method: 'GET' }, fetcher);
  if (typeof result.access_token !== 'string' || !result.access_token) throw new MetaFailure('Meta did not grant an access token. Try connecting again.');
  return result.access_token as string;
}
export async function verifyMetaApp(settings: MetaSettings, fetcher: typeof fetch = fetch): Promise<{ id: string; name: string }> {
  try {
    const token = await tokenRequest({ client_id: settings.appId, client_secret: settings.secret, grant_type: 'client_credentials' }, fetcher, settings);
    const app = await request(graphClient(settings)(settings.appId, token, { fields: 'id,name' }), { headers: auth(token) }, fetcher);
    if (app?.id !== settings.appId || typeof app.name !== 'string' || !app.name.trim()) throw new MetaFailure('Meta App ID could not be verified. Use App settings > Basic > App ID, with its matching App Secret. Do not enter an Instagram account, Facebook Page or Business ID.');
    return { id: app.id, name: app.name.slice(0, 150) };
  } catch (e) {
    if (e instanceof MetaFailure && e.providerCode === 101) throw new MetaFailure('Meta could not validate this application (error 101). Check the App ID under App settings > Basic in Meta Developer Dashboard. If it matches, retry later; this response alone does not confirm that the App Secret is incorrect.', false, 101);
    if (e instanceof MetaFailure && e.providerCode !== undefined && [100, 102, 190].includes(e.providerCode)) throw new MetaFailure(`Meta app verification failed (error ${e.providerCode}). Check the App ID and matching App Secret under App settings > Basic, then retry.`, false, e.providerCode);
    throw e;
  }
}
export async function discoverMetaAccounts(code: string, platform: MetaPlatform, fetcher: typeof fetch = fetch, settings?: MetaSettings): Promise<MetaAccountChoice[]> {
  const resolved = config(settings), graph = graphClient(resolved);
  const { appId, secret, redirect } = resolved;
  const shortToken = await tokenRequest({ client_id: appId, client_secret: secret, redirect_uri: redirect, code }, fetcher, resolved);
  const token = await tokenRequest({ grant_type: 'fb_exchange_token', client_id: appId, client_secret: secret, fb_exchange_token: shortToken }, fetcher, resolved);
  const permissions = await request(graph('me/permissions', token), { headers: auth(token) }, fetcher);
  const granted = new Set((permissions.data || []).filter((p: any) => p.status === 'granted').map((p: any) => p.permission));
  if (scopes(platform).some(scope => !granted.has(scope))) throw new MetaFailure('Required Meta permissions were not granted. Enable the requested permissions and reconnect.');
  const choices = new Map<string, MetaAccountChoice>();
  let after = '';
  for (let page = 0; page < 20; page++) {
    const fields = platform === 'instagram' ? 'id,name,access_token,tasks,instagram_business_account{id,username,name}' : 'id,name,access_token,tasks';
    const result = await request(graph('me/accounts', token, { fields, limit: '100', ...(after ? { after } : {}) }), { headers: auth(token) }, fetcher);
    if (!Array.isArray(result.data)) throw new MetaFailure('Meta did not return a Page list. Reconnect and grant Page access.');
    for (const page of result.data) {
      if (!Array.isArray(page.tasks) || !page.tasks.some((t: string) => ['CREATE_CONTENT', 'MANAGE', 'PROFILE_PLUS_CREATE_CONTENT', 'PROFILE_PLUS_FULL_CONTROL'].includes(t))) continue;
      if (typeof page.access_token !== 'string' || !page.access_token) continue;
      const account = platform === 'instagram' ? page.instagram_business_account : page;
      if (!account || typeof account.id !== 'string' || !/^\d+$/.test(account.id)) continue;
      choices.set(account.id, { external_id: account.id, name: String(account.name || account.username || page.name || platform), username: typeof account.username === 'string' ? account.username : null, token: page.access_token });
    }
    // Use opaque cursors, never a provider-supplied next URL carrying credentials.
    after = typeof result.paging?.cursors?.after === 'string' && result.paging?.next ? result.paging.cursors.after : '';
    if (!after) break;
    if (page === 19) throw new MetaFailure('Too many Pages were returned. Reconnect and grant access only to the Pages you need.');
  }
  if (!choices.size) throw new MetaFailure(platform === 'facebook' ? 'No Page with content publishing access found. Grant access to a Facebook Page you manage.' : 'No linked Instagram Business/Creator account found. Link it to a Facebook Page you manage, then reconnect.');
  return [...choices.values()];
}
// Direct connection with a token the user generated in Graph API Explorer / Access Token Debugger.
// A Page token connects that Page (and its linked Instagram account); a user token connects every
// Page it can publish to. No App Secret or OAuth redirect is needed; nothing is posted.
export async function discoverMetaTokenAccounts(input: unknown, fetcher: typeof fetch = fetch): Promise<Record<MetaPlatform, MetaAccountChoice[]>> {
  const token = typeof input === 'string' ? input.trim() : '';
  if (!/^EAA[A-Za-z0-9]{40,1000}$/.test(token)) throw new MetaFailure('Paste a Facebook Page or user access token (it starts with EAA).');
  const graph = graphClient(), found: Record<MetaPlatform, MetaAccountChoice[]> = { facebook: [], instagram: [] };
  const add = (page: any, pageToken: string) => {
    if (typeof page?.id !== 'string' || !/^\d+$/.test(page.id)) return;
    found.facebook.push({ external_id: page.id, name: String(page.name || 'Facebook Page').slice(0, 100), username: null, token: pageToken });
    const ig = page.instagram_business_account;
    if (typeof ig?.id === 'string' && /^\d+$/.test(ig.id)) found.instagram.push({ external_id: ig.id, name: String(ig.name || ig.username || page.name || 'Instagram').slice(0, 100), username: typeof ig.username === 'string' ? ig.username : null, token: pageToken });
  };
  const fields = 'id,name,instagram_business_account{id,username,name}';
  let pages: any;
  try { pages = await request(graph('me/accounts', token, { fields: `${fields},access_token,tasks`, limit: '100' }), { headers: auth(token) }, fetcher); }
  catch (e) { if (!(e instanceof MetaFailure) || e.providerCode !== 100) throw e; } // a Page token has no /accounts edge
  if (Array.isArray(pages?.data)) {
    for (const page of pages.data) {
      if (!Array.isArray(page.tasks) || !page.tasks.some((t: string) => ['CREATE_CONTENT', 'MANAGE', 'PROFILE_PLUS_CREATE_CONTENT', 'PROFILE_PLUS_FULL_CONTROL'].includes(t))) continue;
      if (typeof page.access_token === 'string' && page.access_token) add(page, page.access_token);
    }
  } else add(await request(graph('me', token, { fields }), { headers: auth(token) }, fetcher), token);
  if (!found.facebook.length) throw new MetaFailure('No Facebook Page with posting access was found for this token. Generate a Page access token with pages_manage_posts.');
  return found;
}
/** `file` is a disk-backed Blob (fs.openAsBlob) so large videos stream instead of loading into memory. */
export async function publishFacebookPost(token: string, pageId: string, post: { title: string; caption: string; bytes?: Buffer; file?: Blob; thumb?: { bytes: Buffer; type: string } | null; settings?: MetaSettings }, fetcher: typeof fetch = fetch) {
  const graph = graphClient(post.settings);
  numericId(pageId);
  let body: BodyInit;
  const video = post.file ?? (post.bytes ? new Blob([new Uint8Array(post.bytes)], { type: 'video/mp4' }) : null);
  if (video) {
    const form = new FormData(); form.set('title', post.title); form.set('description', post.caption);
    form.set('source', video, 'video.mp4');
    // The custom thumbnail goes up together with the video.
    if (post.thumb) form.set('thumb', new Blob([new Uint8Array(post.thumb.bytes)], { type: post.thumb.type }), post.thumb.type === 'image/png' ? 'thumb.png' : 'thumb.jpg');
    body = form;
  } else body = new URLSearchParams({ message: post.caption });
  const url = video ? graph(`${pageId}/videos`, token, {}, 'graph-video.facebook.com') : graph(`${pageId}/feed`, token);
  const result = await request(url, { method: 'POST', headers: auth(token), body }, fetcher, true);
  if (typeof result.id !== 'string' || !/^[\d_]+$/.test(result.id)) throw new MetaFailure('Meta publish receipt is incomplete. Check the Page before reposting.', true);
  return { id: result.id as string, url: video ? `https://www.facebook.com/watch/?v=${result.id}` : `https://www.facebook.com/${result.id}` };
}
/**
 * With `videoUrl` (a temporary link to the video in cloud storage) Instagram fetches the video itself.
 * This is Meta's standard Reels flow and works with Page tokens. Without it, the bytes are sent to
 * Meta's resumable upload host, which Meta only accepts for some app setups (Facebook Login for Business).
 */
export async function publishInstagramReel(token: string, accountId: string, post: { caption: string; bytes?: Buffer; videoUrl?: string; coverUrl?: string | null; settings?: MetaSettings }, fetcher: typeof fetch = fetch, wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const graph = graphClient(post.settings);
  numericId(accountId);
  if (!post.videoUrl && !post.bytes) throw new MetaFailure('Instagram requires an uploaded MP4 video.');
  const setup: Record<string, string> = post.videoUrl ? { media_type: 'REELS', caption: post.caption, video_url: post.videoUrl } : { media_type: 'REELS', caption: post.caption, upload_type: 'resumable' };
  // Instagram fetches a custom cover image from a link (possible when the image is in cloud storage).
  if (post.coverUrl) setup.cover_url = post.coverUrl;
  const created = await request(graph(`${accountId}/media`, token), { method: 'POST', headers: auth(token), body: new URLSearchParams(setup) }, fetcher);
  const container = typeof created.id === 'string' ? numericId(created.id) : null;
  if (!container) throw new MetaFailure('Meta did not create an Instagram upload container.');
  if (!post.videoUrl) {
    let uploaded: any;
    try { uploaded = await request(`https://rupload.facebook.com/ig-api-upload/${version(post.settings)}/${container}`, { method: 'POST', headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(post.bytes!.length), 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(post.bytes!) }, fetcher); }
    catch (e) {
      if (e instanceof MetaFailure && /ProcessingFailed|processing failed/i.test(e.message)) throw new MetaFailure('Meta did not accept a direct video upload for this Instagram connection. Connect cloud video storage (Accounts → Video storage) so Instagram can fetch the video itself, then retry.');
      throw e;
    }
    if (uploaded.success !== true) throw new MetaFailure('Instagram video upload failed. Check the video format and reconnect if needed.');
  }
  let ready = false;
  // Instagram usually needs 30–90 s to process a Reel. No publish occurs during polling; the
  // worker's heartbeat keeps this delivery claimed while we wait (up to six minutes).
  for (let attempt = 0; attempt < 24; attempt++) {
    const status = await request(graph(container, token, { fields: 'status_code,status' }), { headers: auth(token) }, fetcher);
    if (status.status_code === 'FINISHED') { ready = true; break; }
    if (status.status_code === 'ERROR' || status.status_code === 'EXPIRED') throw new MetaFailure(`Instagram could not process this video${typeof status.status === 'string' && status.status.trim() ? ` (${status.status.trim().slice(0, 140)})` : ''}. Reels need MP4 (H.264/AAC), 3 s–15 min, up to 300 MB; 9:16 works best.`);
    if (status.status_code === 'PUBLISHED') throw new MetaFailure('Instagram reports this Reel as published. Check the account before reposting.', true);
    if (attempt < 23) await wait(15000);
  }
  if (!ready) throw new MetaFailure('Instagram is still processing this video after six minutes. No publish request was sent. Retry later.');
  const result = await request(graph(`${accountId}/media_publish`, token), { method: 'POST', headers: auth(token), body: new URLSearchParams({ creation_id: container }) }, fetcher, true);
  if (typeof result.id !== 'string' || !/^\d+$/.test(result.id)) throw new MetaFailure('Instagram publish receipt is incomplete. Check the account before reposting.', true);
  let url: string | null = null;
  try {
    const media = await request(graph(result.id, token, { fields: 'permalink' }), { headers: auth(token) }, fetcher);
    if (typeof media.permalink === 'string') {
      const parsed = new URL(media.permalink);
      if (parsed.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(parsed.hostname)) url = parsed.href;
    }
  } catch { /* Publishing already succeeded; a missing permalink must not trigger a second post. */ }
  return { id: result.id as string, url };
}
