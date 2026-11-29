import { bufferSource, type VideoSource } from './socialVideoSource.js';

export class LinkedInFailure extends Error {
  constructor(message: string, public uncertain = false) { super(message); }
}
// "Sign In with LinkedIn using OpenID Connect" + "Share on LinkedIn" products (self-serve, no review).
const SCOPE = 'openid profile w_member_social';
const API = 'https://api.linkedin.com/rest';
const version = () => /^\d{6}$/.test(process.env.SOCIAL_LINKEDIN_VERSION || '') ? process.env.SOCIAL_LINKEDIN_VERSION! : '202509';

export function linkedinOAuthReady() {
  return !!(process.env.SOCIAL_LINKEDIN_CLIENT_ID && process.env.SOCIAL_LINKEDIN_CLIENT_SECRET && process.env.SOCIAL_LINKEDIN_REDIRECT_URI);
}
function clientConfig() {
  if (!linkedinOAuthReady()) throw new LinkedInFailure('LinkedIn connector is not configured on the server. Set SOCIAL_LINKEDIN_CLIENT_ID, SOCIAL_LINKEDIN_CLIENT_SECRET and SOCIAL_LINKEDIN_REDIRECT_URI in .env, then restart.');
  return { client_id: process.env.SOCIAL_LINKEDIN_CLIENT_ID!, client_secret: process.env.SOCIAL_LINKEDIN_CLIENT_SECRET!, redirect_uri: process.env.SOCIAL_LINKEDIN_REDIRECT_URI! };
}
export function linkedinAuthUrl(state: string) {
  const { client_id, redirect_uri } = clientConfig();
  return `https://www.linkedin.com/oauth/v2/authorization?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri, state, scope: SCOPE })}`;
}

// Provider bodies and tokens must never be returned to the browser or logs.
async function call(url: string, init: RequestInit, fetcher: typeof fetch, couldPublish = false, timeout = 20000) {
  let response: Response;
  try { response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) }); }
  catch { throw new LinkedInFailure('LinkedIn connection interrupted. Check your profile before reposting.', couldPublish); }
  if (!response.ok) {
    if (response.status === 401) throw new LinkedInFailure('LinkedIn authorization expired or was revoked. Reconnect this account.');
    if (response.status === 403) throw new LinkedInFailure('LinkedIn permission is missing. Enable “Share on LinkedIn” for your app and reconnect.');
    if (response.status === 426) throw new LinkedInFailure('LinkedIn API version is no longer supported. Set SOCIAL_LINKEDIN_VERSION to a current YYYYMM version.');
    if (response.status === 429) throw new LinkedInFailure('LinkedIn rate limit reached. Wait before retrying.');
    if (response.status >= 500) throw new LinkedInFailure('LinkedIn result is uncertain. Check your profile before reposting.', couldPublish);
    throw new LinkedInFailure('LinkedIn rejected this request. Check the post text and video.');
  }
  return response;
}
const json = async (response: Response, couldPublish = false) => { try { return await response.json(); } catch { throw new LinkedInFailure('LinkedIn returned an unreadable result.', couldPublish); } };

export async function exchangeLinkedInCode(code: string, fetcher: typeof fetch = fetch) {
  const { client_id, client_secret, redirect_uri } = clientConfig();
  const response = await call('https://www.linkedin.com/oauth/v2/accessToken', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id, client_secret, redirect_uri }) }, fetcher);
  const result = await json(response);
  if (typeof result.access_token !== 'string' || !result.access_token) throw new LinkedInFailure('LinkedIn did not grant access. Try connecting again.');
  const granted = String(result.scope || '').split(/[ ,]+/);
  if (!granted.includes('w_member_social')) throw new LinkedInFailure('LinkedIn did not grant posting permission. Add the “Share on LinkedIn” product to your app and reconnect.');
  const seconds = Number.isFinite(result.expires_in) ? Number(result.expires_in) : 5184000;
  return { token: result.access_token as string, expires_at: new Date(Date.now() + seconds * 1000).toISOString() };
}
export async function linkedinProfile(token: string, fetcher: typeof fetch = fetch) {
  const result = await json(await call('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${token}` } }, fetcher));
  if (typeof result.sub !== 'string' || !/^[A-Za-z0-9_-]{3,100}$/.test(result.sub)) throw new LinkedInFailure('LinkedIn did not return a member ID. Try connecting again.');
  return { external_id: result.sub as string, name: String(result.name || [result.given_name, result.family_name].filter(Boolean).join(' ') || 'LinkedIn profile').slice(0, 100), username: null };
}

const headers = (token: string, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${token}`, 'LinkedIn-Version': version(), 'X-Restli-Protocol-Version': '2.0.0', ...extra });

async function uploadVideo(token: string, owner: string, source: VideoSource, fetcher: typeof fetch, thumbnail?: { bytes: Buffer; type: string } | null) {
  const init = await json(await call(`${API}/videos?action=initializeUpload`, { method: 'POST', headers: headers(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ initializeUploadRequest: { owner, fileSizeBytes: source.size, uploadCaptions: false, uploadThumbnail: !!thumbnail } }) }, fetcher));
  const value = init?.value, parts = value?.uploadInstructions;
  if (typeof value?.video !== 'string' || !Array.isArray(parts) || !parts.length) throw new LinkedInFailure('LinkedIn did not start the video upload.');
  const etags: string[] = [];
  for (const part of parts) {
    const target = new URL(part.uploadUrl);
    if (target.protocol !== 'https:' || !/(^|\.)linkedin\.com$/.test(target.hostname)) throw new LinkedInFailure('LinkedIn returned an unexpected upload address.');
    const first = Number(part.firstByte), last = Number(part.lastByte);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last < first || last >= source.size) throw new LinkedInFailure('LinkedIn returned an invalid upload plan.');
    const uploaded = await call(target.href, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(await source.read(first, last + 1)) }, fetcher, false, 300000);
    const etag = uploaded.headers.get('etag');
    if (!etag) throw new LinkedInFailure('LinkedIn video upload was incomplete. Retry later.');
    etags.push(etag);
  }
  // Custom thumbnail: LinkedIn returns a separate upload link when asked for one. Best effort.
  if (thumbnail && typeof value.thumbnailUploadUrl === 'string') {
    const target = new URL(value.thumbnailUploadUrl);
    if (target.protocol === 'https:' && /(^|\.)linkedin\.com$/.test(target.hostname)) {
      await call(target.href, { method: 'PUT', headers: { 'Content-Type': thumbnail.type }, body: new Uint8Array(thumbnail.bytes) }, fetcher, false, 60000).catch(() => undefined);
    }
  }
  await call(`${API}/videos?action=finalizeUpload`, { method: 'POST', headers: headers(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ finalizeUploadRequest: { video: value.video, uploadToken: value.uploadToken || '', uploadedPartIds: etags } }) }, fetcher);
  return value.video as string;
}

export async function publishLinkedInPost(credential: { token: string; expires_at?: string }, memberId: string, post: { title: string; caption: string; bytes?: Buffer; source?: VideoSource; thumbnail?: { bytes: Buffer; type: string } | null }, fetcher: typeof fetch = fetch) {
  if (credential.expires_at && Date.parse(credential.expires_at) <= Date.now()) throw new LinkedInFailure('LinkedIn access expired (it lasts about 60 days). Reconnect this account.');
  if (!/^[A-Za-z0-9_-]{3,100}$/.test(memberId)) throw new LinkedInFailure('Invalid LinkedIn member ID. Reconnect this account.');
  const author = `urn:li:person:${memberId}`;
  const source = post.source ?? (post.bytes ? bufferSource(post.bytes) : null);
  const video = source ? await uploadVideo(credential.token, author, source, fetcher, post.thumbnail) : null;
  if (!video && !post.caption) throw new LinkedInFailure('Add text or a video for LinkedIn.');
  const body = {
    author, commentary: post.caption.slice(0, 3000), visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false,
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    ...(video ? { content: { media: { id: video, title: post.title.slice(0, 200) } } } : {}),
  };
  const response = await call(`${API}/posts`, { method: 'POST', headers: headers(credential.token, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) }, fetcher, true, 30000);
  const id = response.headers.get('x-restli-id') || response.headers.get('x-linkedin-id');
  if (!id || !/^urn:li:(share|ugcPost):\d+$/.test(id)) throw new LinkedInFailure('LinkedIn publish receipt is incomplete. Check your profile before reposting.', true);
  return { id, url: `https://www.linkedin.com/feed/update/${id}/` };
}
