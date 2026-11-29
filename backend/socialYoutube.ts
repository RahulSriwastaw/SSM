import { normalizeYoutubeTags, SOCIAL_UPLOAD_PART_BYTES } from '../services/socialMedia.js';
import { bufferSource, type VideoSource } from './socialVideoSource.js';
export class YoutubeFailure extends Error {
  constructor(message: string, public uncertain = false) { super(message); }
}
const SCOPE = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';

export function youtubeOAuthReady() {
  return !!(process.env.SOCIAL_YOUTUBE_CLIENT_ID && process.env.SOCIAL_YOUTUBE_CLIENT_SECRET && process.env.SOCIAL_YOUTUBE_REDIRECT_URI);
}
function clientConfig() {
  if (!youtubeOAuthReady()) throw new Error('YouTube connector is not configured on the server. Set SOCIAL_YOUTUBE_CLIENT_ID, SOCIAL_YOUTUBE_CLIENT_SECRET and SOCIAL_YOUTUBE_REDIRECT_URI.');
  return { client_id: process.env.SOCIAL_YOUTUBE_CLIENT_ID!, client_secret: process.env.SOCIAL_YOUTUBE_CLIENT_SECRET!, redirect_uri: process.env.SOCIAL_YOUTUBE_REDIRECT_URI! };
}
export function youtubeAuthUrl(state: string) {
  const { client_id, redirect_uri } = clientConfig();
  const params = new URLSearchParams({ client_id, redirect_uri, response_type: 'code', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', scope: SCOPE, state });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}
async function tokenRequest(body: Record<string, string>, fetcher: typeof fetch) {
  let response: Response;
  try { response = await fetcher('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), signal: AbortSignal.timeout(20000) }); }
  catch { throw new YoutubeFailure('Google connection interrupted. Reconnect this channel.', true); }
  let result: any;
  try { result = await response.json(); } catch { throw new YoutubeFailure('Google returned an unreadable result. Reconnect this channel.', true); }
  if (!response.ok) throw new YoutubeFailure(result?.error === 'invalid_grant' ? 'Google authorization expired or was revoked. Reconnect this channel.' : 'Google rejected the authorization. Try connecting again.');
  return result;
}
export async function exchangeYoutubeCode(code: string, fetcher: typeof fetch = fetch) {
  const { client_id, client_secret, redirect_uri } = clientConfig();
  const result = await tokenRequest({ code, client_id, client_secret, redirect_uri, grant_type: 'authorization_code' }, fetcher);
  if (typeof result.refresh_token !== 'string' || typeof result.access_token !== 'string') throw new YoutubeFailure('Google did not grant offline access. Reconnect and approve offline access for this app.');
  return { refreshToken: result.refresh_token as string, accessToken: result.access_token as string };
}
export async function youtubeAccessToken(refreshToken: string, fetcher: typeof fetch = fetch) {
  const { client_id, client_secret } = clientConfig();
  const result = await tokenRequest({ refresh_token: refreshToken, client_id, client_secret, grant_type: 'refresh_token' }, fetcher);
  if (typeof result.access_token !== 'string') throw new YoutubeFailure('Could not refresh Google access. Reconnect this channel.');
  return result.access_token as string;
}
export async function youtubeChannelInfo(accessToken: string, fetcher: typeof fetch = fetch) {
  let response: Response;
  try { response = await fetcher('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20000) }); }
  catch { throw new YoutubeFailure('Google connection interrupted. Try connecting again.', true); }
  let result: any;
  try { result = await response.json(); } catch { throw new YoutubeFailure('Google returned an unreadable result.'); }
  if (!response.ok) throw new YoutubeFailure('Could not read this Google account’s channel.');
  const channel = result.items?.[0];
  if (!channel) throw new Error('No YouTube channel found on this Google account. Create a channel first, then reconnect.');
  const handle = typeof channel.snippet?.customUrl === 'string' ? channel.snippet.customUrl.replace(/^@/, '') : null;
  return { external_id: String(channel.id), username: handle, name: String(channel.snippet?.title || 'YouTube channel') };
}
/**
 * Sets a custom thumbnail after the upload. Never fails the delivery: the video is already
 * published, so problems come back as a note (YouTube allows custom thumbnails only on
 * phone-verified channels).
 */
export async function setYoutubeThumbnail(accessToken: string, videoId: string, thumbnail: { bytes: Buffer; type: string }, fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetcher(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, {
      method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': thumbnail.type }, body: new Uint8Array(thumbnail.bytes), signal: AbortSignal.timeout(60000),
    });
    if (response.ok) return null;
    if (response.status === 403) return 'Published, but YouTube did not accept the custom thumbnail: verify the channel by phone (YouTube Studio → Settings → Channel → Feature eligibility), then set it in YouTube Studio.';
    return `Published, but the custom thumbnail was not set (YouTube HTTP ${response.status}). Set it in YouTube Studio.`;
  } catch { return 'Published, but the custom thumbnail could not be sent. Set it in YouTube Studio.'; }
}
export async function publishYoutubeVideo(accessToken: string, video: { title: string; description: string; bytes?: Buffer; source?: VideoSource; tags?: string[]; madeForKids: boolean; thumbnail?: { bytes: Buffer; type: string } | null }, fetcher: typeof fetch = fetch): Promise<{ id: string; url: string; note?: string | null }> {
  if (typeof video.madeForKids !== 'boolean') throw new YoutubeFailure('Choose Yes or No for the YouTube audience before publishing.');
  const source = video.source ?? (video.bytes ? bufferSource(video.bytes) : null);
  if (!source) throw new YoutubeFailure('YouTube requires a video.');
  const tags = normalizeYoutubeTags(video.tags);
  let start: Response;
  try {
    start = await fetcher('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(source.size) },
      body: JSON.stringify({ snippet: { title: video.title.replace(/[<>]/g, ''), description: video.description.replace(/[<>]/g, ''), ...(tags.length ? { tags } : {}) }, status: { privacyStatus: 'public', selfDeclaredMadeForKids: video.madeForKids } }),
      signal: AbortSignal.timeout(25000),
    });
  } catch { throw new YoutubeFailure('YouTube connection interrupted. Check the channel before reposting.', true); }
  if (!start.ok) {
    if (start.status === 401) throw new YoutubeFailure('Google authorization expired. Reconnect this channel.');
    if (start.status >= 500) throw new YoutubeFailure('YouTube is temporarily unavailable. Retry later.', true);
    throw new YoutubeFailure('YouTube rejected this upload. Check the video and try again.');
  }
  const location = start.headers.get('location');
  if (!location) throw new YoutubeFailure('YouTube did not provide an upload session. Check the channel before reposting.', true);
  // Send the file in parts. A 308 reply says how much YouTube has; after a dropped
  // connection we ask for that status and continue instead of starting over.
  const total = source.size;
  let offset = 0, retries = 0, upload: Response | null = null;
  while (!upload) {
    let response: Response;
    try {
      if (retries > 0) {
        response = await fetcher(location, { method: 'PUT', headers: { 'Content-Range': `bytes */${total}`, 'Content-Length': '0' }, signal: AbortSignal.timeout(60000) });
      } else {
        const end = Math.min(offset + SOCIAL_UPLOAD_PART_BYTES, total);
        const chunk = await source.read(offset, end);
        response = await fetcher(location, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(chunk.length), 'Content-Range': `bytes ${offset}-${end - 1}/${total}` }, body: new Uint8Array(chunk), signal: AbortSignal.timeout(300000) });
      }
    } catch {
      if (++retries > 5) throw new YoutubeFailure('Video upload to YouTube was interrupted. Check the channel before reposting.', true);
      await new Promise(resolve => setTimeout(resolve, Math.min(30000, 1000 * 2 ** retries)));
      continue;
    }
    if (response.status === 308) {
      const range = /bytes=0-(\d+)/.exec(response.headers.get('range') || '');
      offset = range ? Number(range[1]) + 1 : 0; retries = 0;
      continue;
    }
    if (response.status >= 500 && retries < 5) { retries++; await new Promise(resolve => setTimeout(resolve, Math.min(30000, 1000 * 2 ** retries))); continue; }
    upload = response;
  }
  let result: any;
  try { result = await upload.json(); } catch { throw new YoutubeFailure('YouTube returned an unreadable result after upload. Check the channel before reposting.', true); }
  if (!upload.ok || typeof result.id !== 'string') {
    if (upload.status >= 500) throw new YoutubeFailure('Upload result is uncertain. Check the channel before reposting.', true);
    throw new YoutubeFailure('YouTube rejected this upload. Check the video and try again.');
  }
  const note = video.thumbnail ? await setYoutubeThumbnail(accessToken, result.id, video.thumbnail, fetcher) : null;
  return { id: result.id as string, url: `https://youtu.be/${result.id}`, ...(note ? { note } : {}) };
}
