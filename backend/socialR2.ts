import { createHash, randomUUID } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import { decryptSocialToken, encryptSocialToken } from './socialCrypto.js';

// S3-compatible video storage: Cloudflare R2 or Backblaze B2. (Module and table keep the
// original "r2" names so existing saved settings and assets continue to work.)
export class R2Failure extends Error {}
export type StorageProvider = 'r2' | 'b2';
export interface R2Settings {
  provider?: StorageProvider; accountId: string; jurisdiction: '' | 'eu' | 'fedramp'; region?: string;
  bucket: string; accessKeyId: string; secret: string; verifiedAt?: string; corsReady?: boolean;
  /** Set when the storage comes from server environment variables and is shared by every user. */
  shared?: boolean;
}

// ── Shared storage from the server environment ─────────────────────────────────
// SOCIAL_STORAGE_PROVIDER=b2|r2, SOCIAL_STORAGE_ENDPOINT (B2: s3.<region>.backblazeb2.com) or
// SOCIAL_STORAGE_ACCOUNT_ID (R2), SOCIAL_STORAGE_BUCKET, SOCIAL_STORAGE_KEY_ID, SOCIAL_STORAGE_SECRET.
// When set, every user's videos and thumbnails go to this one bucket; keys never reach the browser.
let sharedCache: { signature: string; settings: R2Settings | null } | null = null;
let sharedCorsReady = false;
export function sharedStorageSettings(): R2Settings | undefined {
  const env = process.env;
  const signature = ['PROVIDER', 'ENDPOINT', 'ACCOUNT_ID', 'BUCKET', 'KEY_ID', 'SECRET'].map(k => env[`SOCIAL_STORAGE_${k}`] || '').join('|');
  if (!sharedCache || sharedCache.signature !== signature) {
    let settings: R2Settings | null = null;
    if (env.SOCIAL_STORAGE_BUCKET && env.SOCIAL_STORAGE_KEY_ID && env.SOCIAL_STORAGE_SECRET) {
      try {
        settings = validateR2Settings({ provider: env.SOCIAL_STORAGE_PROVIDER === 'r2' ? 'r2' : 'b2', endpoint: env.SOCIAL_STORAGE_ENDPOINT, accountId: env.SOCIAL_STORAGE_ACCOUNT_ID || env.SOCIAL_STORAGE_ENDPOINT, bucket: env.SOCIAL_STORAGE_BUCKET, accessKeyId: env.SOCIAL_STORAGE_KEY_ID, secret: env.SOCIAL_STORAGE_SECRET });
      } catch (e) { console.warn(`[social] Shared storage settings are invalid: ${e instanceof Error ? e.message : ''}`); }
    }
    sharedCache = { signature, settings };
  }
  if (!sharedCache.settings) return undefined;
  const direct = process.env.SOCIAL_STORAGE_DIRECT_UPLOAD !== 'false' && sharedCorsReady;
  return { ...sharedCache.settings, verifiedAt: 'environment', corsReady: direct, shared: true };
}
/** Website addresses allowed to upload straight to the shared bucket (comma separated). */
export const sharedStorageOrigins = () => (process.env.SOCIAL_STORAGE_CORS_ORIGINS || process.env.APP_URL || '').split(',').map(v => v.trim()).filter(Boolean)
  .map(v => { try { return new URL(v).origin; } catch { return ''; } }).filter(Boolean);
/** Server start-up: checks the shared bucket and sets its CORS rule so browsers can upload directly. */
export async function prepareSharedStorage(fetcher: typeof fetch = fetch) {
  const settings = sharedStorageSettings();
  if (!settings) return null;
  await verifyR2(settings, fetcher);
  const origins = sharedStorageOrigins();
  sharedCorsReady = origins.length ? await applyR2Cors(settings, origins, fetcher) : false;
  return { bucket: settings.bucket, provider: settings.provider, directUpload: sharedCorsReady, origins };
}

export const providerLabel = (s?: Pick<R2Settings, 'provider'>) => s?.provider === 'b2' ? 'Backblaze B2' : 'Cloudflare R2';
const host = (s: R2Settings) => s.provider === 'b2' ? `s3.${s.region}.backblazeb2.com` : `${s.accountId}${s.jurisdiction ? `.${s.jurisdiction}` : ''}.r2.cloudflarestorage.com`;
const objectUrl = (s: R2Settings, key: string) => `https://${host(s)}/${s.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
const client = (s: R2Settings) => new AwsClient({ accessKeyId: s.accessKeyId, secretAccessKey: s.secret, service: 's3', region: s.provider === 'b2' ? s.region! : 'auto' });
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** R2: Account ID or the "S3 API" URL. B2: the bucket's S3 Endpoint (s3.<region>.backblazeb2.com). */
export function validateR2Settings(input: any, previous?: R2Settings): R2Settings {
  const text = (v: unknown, max: number) => typeof v === 'string' && v.length <= max ? v.trim() : '';
  const provider: StorageProvider = input?.provider === 'b2' ? 'b2' : 'r2';
  let bucket = text(input?.bucket, 63).toLowerCase(), accountId = '', jurisdiction: R2Settings['jurisdiction'] = '', region = '';
  if (provider === 'b2') {
    const endpoint = /^(?:https:\/\/)?s3\.([a-z]{2}-[a-z]+-\d{3})\.backblazeb2\.com\/?$/.exec(text(input?.endpoint ?? input?.accountId, 300).toLowerCase());
    if (!endpoint) throw new R2Failure('Enter the bucket’s S3 Endpoint from Backblaze → Buckets, for example s3.us-west-004.backblazeb2.com.');
    region = endpoint[1];
  } else {
    accountId = text(input?.accountId, 300).toLowerCase();
    const endpoint = /^(?:https:\/\/)?([a-f0-9]{32})(?:\.(eu|fedramp))?\.r2\.cloudflarestorage\.com(?:\/([a-z0-9][a-z0-9-]{1,61}[a-z0-9]))?\/?$/.exec(accountId);
    if (endpoint) { accountId = endpoint[1]; jurisdiction = (endpoint[2] || '') as R2Settings['jurisdiction']; bucket = bucket || endpoint[3] || ''; }
    else if (input?.jurisdiction === 'eu' || input?.jurisdiction === 'fedramp') jurisdiction = input.jurisdiction;
    if (!/^[a-f0-9]{32}$/.test(accountId)) throw new R2Failure('Enter your Cloudflare Account ID (32 characters) or the S3 API URL from R2 → bucket → Settings.');
  }
  if (!BUCKET.test(bucket)) throw new R2Failure('Enter the bucket name (lowercase letters, numbers and hyphens).');
  const accessKeyId = text(input?.accessKeyId, 128);
  const secret = text(input?.secret, 256) || (previous && previous.accessKeyId === accessKeyId && (previous.provider || 'r2') === provider ? previous.secret : '');
  const keyLabel = provider === 'b2' ? 'keyID' : 'Access Key ID', secretLabel = provider === 'b2' ? 'applicationKey' : 'Secret Access Key';
  // A 12-character keyID is the account ID, i.e. the Master Application Key, which B2's S3 API does not accept.
  if (provider === 'b2' && /^[a-f0-9]{12}$/i.test(accessKeyId)) throw new R2Failure('This is your Backblaze Account ID / Master Application Key. Backblaze does not allow the master key for S3 uploads. Go to Application Keys → Add a New Application Key (Read and Write) and use that keyID (25 characters, starts with 00) and applicationKey (starts with K).');
  if (!/^[A-Za-z0-9]{20,128}$/.test(accessKeyId)) throw new R2Failure(`Enter the ${keyLabel} of your ${provider === 'b2' ? 'Backblaze application key' : 'R2 API token'}.`);
  if (!secret) throw new R2Failure(`Enter the ${secretLabel}. It is shown only once when the key is created.`);
  if (!/^[A-Za-z0-9+/=]{20,128}$/.test(secret)) throw new R2Failure(`The ${secretLabel} looks wrong. Copy it exactly as shown when the key was created.`);
  return provider === 'b2' ? { provider, accountId: '', jurisdiction: '', region, bucket, accessKeyId, secret } : { provider, accountId, jurisdiction, bucket, accessKeyId, secret };
}

async function call(s: R2Settings, method: string, key: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}, fetcher: typeof fetch = fetch, timeout = 30000) {
  let response: Response;
  try {
    const signed = await client(s).sign(objectUrl(s, key), { method, headers: init.headers, body: init.body });
    response = await fetcher(signed, { signal: AbortSignal.timeout(timeout) });
  } catch { throw new R2Failure(`Could not reach ${providerLabel(s)}. Check your internet connection and try again.`); }
  if (response.status === 403 || response.status === 401) throw new R2Failure(s.provider === 'b2'
    ? 'Backblaze B2 rejected the key. Use an application key with Read and Write access to this bucket.'
    : 'Cloudflare R2 rejected the keys. Use an R2 API token with “Object Read & Write” permission for this bucket.');
  if (response.status === 404 && method !== 'HEAD' && method !== 'GET') throw new R2Failure('Bucket not found. Check the bucket name and endpoint.');
  return response;
}

/** Writes, reads and deletes a tiny object, so a saved setup is known to work. */
export async function verifyR2(s: R2Settings, fetcher: typeof fetch = fetch) {
  const key = `_textextract-check/${randomUUID()}.txt`, body = `ok ${Date.now()}`;
  const put = await call(s, 'PUT', key, { body, headers: { 'Content-Type': 'text/plain' } }, fetcher);
  if (!put.ok) throw new R2Failure(put.status === 404 ? 'Bucket not found. Check the bucket name and endpoint.' : `${providerLabel(s)} did not accept a test file (HTTP ${put.status}).`);
  const get = await call(s, 'GET', key, {}, fetcher);
  if (!get.ok || await get.text() !== body) throw new R2Failure(`${providerLabel(s)} test file could not be read back. Check the key has Read permission.`);
  await call(s, 'DELETE', key, {}, fetcher);
}

/** Small objects (thumbnails) are written by the server in one request. */
export async function putObjectR2(s: R2Settings, key: string, body: Uint8Array, contentType: string, fetcher: typeof fetch = fetch) {
  const response = await call(s, 'PUT', key, { body, headers: { 'Content-Type': contentType } }, fetcher, 60000);
  if (!response.ok) throw new R2Failure(`${providerLabel(s)} did not accept the image (HTTP ${response.status}).`);
}
export async function getObjectR2(s: R2Settings, key: string, fetcher: typeof fetch = fetch) {
  const response = await call(s, 'GET', key, {}, fetcher, 60000);
  if (!response.ok) throw new R2Failure(`Could not read the image from ${providerLabel(s)} (HTTP ${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}

// ── Multipart upload (large videos are sent in parts) ───────────────────────────
/** Signed S3 request with query parameters (key '' = the bucket itself). Returns the response and its text. */
export async function s3Request(s: R2Settings, method: string, key: string, query: Record<string, string>, init: { body?: BodyInit; headers?: Record<string, string> } = {}, fetcher: typeof fetch = fetch, timeout = 60000) {
  return signedQuery(s, method, key, query, init, fetcher, timeout);
}
async function signedQuery(s: R2Settings, method: string, key: string, query: Record<string, string>, init: { body?: BodyInit; headers?: Record<string, string> } = {}, fetcher: typeof fetch = fetch, timeout = 60000) {
  const url = new URL(objectUrl(s, key));
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  let response: Response;
  try { response = await fetcher(await client(s).sign(url.href, { method, headers: init.headers, body: init.body }), { signal: AbortSignal.timeout(timeout) }); }
  catch { throw new R2Failure(`Could not reach ${providerLabel(s)}. Check your internet connection and try again.`); }
  const text = await response.text().catch(() => '');
  // S3 can report a failed CompleteMultipartUpload inside an HTTP 200 body.
  if (!response.ok || /<Error>/.test(text)) throw new R2Failure(`${providerLabel(s)} rejected the upload step (HTTP ${response.status}). Try uploading again.`);
  return { response, text };
}
const xmlValue = (xml: string, tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1];
const unquote = (etag: string) => etag.replace(/&quot;/g, '"');

export async function createMultipartR2(s: R2Settings, key: string, fetcher: typeof fetch = fetch) {
  const { text } = await signedQuery(s, 'POST', key, { uploads: '' }, { headers: { 'Content-Type': 'video/mp4' } }, fetcher);
  const uploadId = xmlValue(text, 'UploadId');
  if (!uploadId) throw new R2Failure(`${providerLabel(s)} did not start the upload. Try again.`);
  return uploadId;
}
/** A short-lived link the browser uses to PUT one part directly to the bucket. */
export async function presignPartR2(s: R2Settings, key: string, uploadId: string, partNumber: number, seconds = 3600) {
  const url = new URL(objectUrl(s, key));
  url.searchParams.set('partNumber', String(partNumber)); url.searchParams.set('uploadId', uploadId); url.searchParams.set('X-Amz-Expires', String(seconds));
  return (await client(s).sign(url.href, { method: 'PUT', aws: { signQuery: true } })).url;
}
/** Server-side part upload, used when the bucket's CORS rule does not allow the browser. */
export async function uploadPartR2(s: R2Settings, key: string, uploadId: string, partNumber: number, body: Uint8Array, fetcher: typeof fetch = fetch) {
  await signedQuery(s, 'PUT', key, { partNumber: String(partNumber), uploadId }, { body }, fetcher, 300000);
}
/** The bucket's own record of received parts (so no ETags have to travel through the browser). */
export async function listPartsR2(s: R2Settings, key: string, uploadId: string, fetcher: typeof fetch = fetch) {
  const parts: { partNumber: number; etag: string; size: number }[] = [];
  let marker = '';
  for (let page = 0; page < 20; page++) {
    const { text } = await signedQuery(s, 'GET', key, { uploadId, 'max-parts': '1000', ...(marker ? { 'part-number-marker': marker } : {}) }, {}, fetcher);
    for (const match of text.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
      const partNumber = Number(xmlValue(match[1], 'PartNumber')), etag = xmlValue(match[1], 'ETag'), size = Number(xmlValue(match[1], 'Size'));
      if (partNumber > 0 && etag) parts.push({ partNumber, etag: unquote(etag), size });
    }
    if (xmlValue(text, 'IsTruncated') !== 'true') break;
    marker = xmlValue(text, 'NextPartNumberMarker') || '';
    if (!marker) break;
  }
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}
export async function completeMultipartR2(s: R2Settings, key: string, uploadId: string, parts: { partNumber: number; etag: string }[], fetcher: typeof fetch = fetch) {
  const xml = `<CompleteMultipartUpload>${parts.map(p => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag.replace(/[<>&]/g, '')}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
  await signedQuery(s, 'POST', key, { uploadId }, { body: xml, headers: { 'Content-Type': 'application/xml' } }, fetcher, 300000);
}
export async function abortMultipartR2(s: R2Settings, key: string, uploadId: string, fetcher: typeof fetch = fetch) {
  await signedQuery(s, 'DELETE', key, { uploadId }, {}, fetcher).catch(() => undefined);
}

export function r2CorsRules(origin: string) {
  return [{ AllowedOrigins: [origin], AllowedMethods: ['PUT', 'GET', 'HEAD'], AllowedHeaders: ['content-type'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }];
}
/** Lets the browser upload straight to the bucket. Returns false when the key may not change bucket settings. */
export async function applyR2Cors(s: R2Settings, originOrOrigins: string | string[], fetcher: typeof fetch = fetch) {
  const origins = Array.isArray(originOrOrigins) ? originOrOrigins : [originOrOrigins];
  return s.provider === 'b2' ? applyB2Cors(s, origins, fetcher) : applyS3Cors(s, origins, fetcher);
}
async function applyS3Cors(s: R2Settings, origins: string[], fetcher: typeof fetch) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration><CORSRule>${origins.map(o => `<AllowedOrigin>${o.replace(/[<>&"]/g, '')}</AllowedOrigin>`).join('')}<AllowedMethod>PUT</AllowedMethod><AllowedMethod>GET</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>content-type</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>`;
  try {
    const signed = await client(s).sign(`https://${host(s)}/${s.bucket}?cors`, { method: 'PUT', body: xml, headers: { 'Content-Type': 'application/xml', 'Content-MD5': createHash('md5').update(xml).digest('base64') } });
    return (await fetcher(signed, { signal: AbortSignal.timeout(20000) })).ok;
  } catch { return false; }
}
// Backblaze's web UI only offers download (GET) CORS, so upload rules are set through its native API.
// Other CORS rules on the bucket are kept; only ours (by name) is replaced.
async function applyB2Cors(s: R2Settings, origins: string[], fetcher: typeof fetch) {
  try {
    const authResponse = await fetcher('https://api.backblazeb2.com/b2api/v3/b2_authorize_account', { headers: { Authorization: `Basic ${Buffer.from(`${s.accessKeyId}:${s.secret}`).toString('base64')}` }, signal: AbortSignal.timeout(20000) });
    if (!authResponse.ok) return false;
    const auth: any = await authResponse.json();
    const apiUrl = auth?.apiInfo?.storageApi?.apiUrl;
    if (typeof apiUrl !== 'string' || !/^https:\/\/api\d*\.backblazeb2\.com$/.test(apiUrl) || typeof auth.authorizationToken !== 'string') return false;
    const post = (op: string, body: object) => fetcher(`${apiUrl}/b2api/v3/${op}`, { method: 'POST', headers: { Authorization: auth.authorizationToken, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const listed = await post('b2_list_buckets', { accountId: auth.accountId, bucketName: s.bucket });
    const bucket = listed.ok ? (await listed.json() as any)?.buckets?.[0] : null;
    if (!bucket?.bucketId) return false;
    const corsRules = [...(Array.isArray(bucket.corsRules) ? bucket.corsRules.filter((r: any) => r?.corsRuleName !== 'textextract-uploads') : []),
      { corsRuleName: 'textextract-uploads', allowedOrigins: origins, allowedOperations: ['s3_put', 's3_get', 's3_head'], allowedHeaders: ['content-type'], exposeHeaders: ['etag'], maxAgeSeconds: 3600 }];
    return (await post('b2_update_bucket', { accountId: auth.accountId, bucketId: bucket.bucketId, corsRules })).ok;
  } catch { return false; }
}

/** Time-limited links; the browser never receives the keys. */
export async function presignR2(s: R2Settings, method: 'PUT' | 'GET', key: string, seconds: number) {
  const url = new URL(objectUrl(s, key)); url.searchParams.set('X-Amz-Expires', String(Math.max(60, Math.min(seconds, 604800))));
  const signed = await client(s).sign(url.href, { method, aws: { signQuery: true } });
  return signed.url;
}
export async function headR2(s: R2Settings, key: string, fetcher: typeof fetch = fetch) {
  const response = await call(s, 'HEAD', key, {}, fetcher);
  if (response.status === 404) return null;
  if (!response.ok) throw new R2Failure(`${providerLabel(s)} could not check the file (HTTP ${response.status}).`);
  return { size: Number(response.headers.get('content-length') || -1), contentType: response.headers.get('content-type') || '' };
}
export async function deleteR2(s: R2Settings, key: string, fetcher: typeof fetch = fetch) { await call(s, 'DELETE', key, {}, fetcher); }

/** The storage a user uploads to: the shared server bucket when configured, otherwise their own settings. */
export async function loadR2Settings(db: any, uid: string): Promise<R2Settings | undefined> {
  return sharedStorageSettings() ?? loadOwnR2Settings(db, uid);
}
// A user's own settings are encrypted like other credentials.
export async function loadOwnR2Settings(db: any, uid: string): Promise<R2Settings | undefined> {
  const result = await db.from('social_r2_configs').select('payload_enc').eq('owner_uid', uid).maybeSingle();
  if (result.error) throw new R2Failure('Could not load storage settings. Check social database setup.');
  if (!result.data) return undefined;
  const settings = JSON.parse(decryptSocialToken(result.data.payload_enc, uid)) as R2Settings;
  return { ...settings, provider: settings.provider || 'r2' };
}
export async function saveR2Settings(db: any, uid: string, settings: R2Settings) {
  const result = await db.from('social_r2_configs').upsert({ id: uid, owner_uid: uid, payload_enc: encryptSocialToken(JSON.stringify(settings), uid), updated_at: new Date().toISOString() }, { onConflict: 'owner_uid' }).select('id').single();
  if (result.error) throw new R2Failure('Could not save storage settings. Check social database setup.');
}
export const r2Key = (storagePath: string) => `textextract/${storagePath}`;
/** Settings for reading an asset that was uploaded to a specific bucket. */
export async function r2SettingsFor(db: any, uid: string, bucket: string) {
  const shared = sharedStorageSettings();
  if (shared?.bucket === bucket) return shared;
  const settings = await loadOwnR2Settings(db, uid).catch(() => undefined);
  if (!settings?.verifiedAt) throw new R2Failure('This video is stored in cloud storage, but storage is not connected. Reconnect it in Accounts → Video storage.');
  if (settings.bucket !== bucket) throw new R2Failure(`This video is stored in bucket “${bucket}”. Reconnect that bucket to use it.`);
  return settings;
}
export const publicR2Settings = (s?: R2Settings) => ({ shared: !!s?.shared, connected: !!s?.verifiedAt, corsReady: !!s?.corsReady, provider: s?.provider || 'r2', providerLabel: providerLabel(s), accountId: s?.accountId || '', jurisdiction: s?.jurisdiction || '', endpoint: s?.provider === 'b2' ? `s3.${s.region}.backblazeb2.com` : '', bucket: s?.bucket || '', accessKeyId: s?.shared ? '' : s?.accessKeyId || '', secretSaved: !!s?.secret });
