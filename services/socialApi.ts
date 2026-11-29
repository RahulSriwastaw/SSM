import { apiFetch } from './apiClient';
import type { SocialSnapshot, SocialDraft, SocialPost, SocialAsset } from './socialMedia';

export async function socialRequest<T = any>(path = '', method = 'GET', body?: unknown): Promise<T> {
  const response = await apiFetch(`/api/social${path}`, { method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}
export const loadSocialWorkspace = () => socialRequest<SocialSnapshot>();
export const saveSocialPost = (draft: SocialDraft, id?: string) => socialRequest<SocialPost>(id ? `/posts/${id}` : '/posts', id ? 'PUT' : 'POST', draft);

type UploadPlan = { mode: 'direct-parts' | 'server-parts'; partSize: number; parts: number } | { mode: 'single'; signedUrl: string };
const PARALLEL_PARTS = 3, PART_ATTEMPTS = 4;

/** PUT with upload progress (fetch cannot report it). Resolves with the HTTP status. */
function putWithProgress(url: string, body: Blob, headers: Record<string, string>, onProgress: (loaded: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = e => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = `Upload failed (HTTP ${xhr.status}).`;
      try { message = JSON.parse(xhr.responseText).error || message; } catch { /* storage error body is XML */ }
      reject(Object.assign(new Error(message), { status: xhr.status }));
    };
    xhr.onerror = () => reject(new Error('Upload interrupted. Check your connection.'));
    xhr.send(body);
  });
}

/**
 * Uploads an MP4 (up to 2 GB) in parts: three at a time, each retried a few times,
 * so a slow or dropped connection does not restart the whole video.
 */
export async function uploadSocialVideo(file: File, folderId: string | null, progress: (percent: number) => void): Promise<SocialAsset> {
  const { asset, upload } = await socialRequest<{ asset: SocialAsset; upload: UploadPlan }>('/assets/upload', 'POST', { name: file.name, type: file.type || 'video/mp4', size: file.size, folder_id: folderId });
  try {
    if (upload.mode === 'single') {
      await putWithProgress(upload.signedUrl, file, { 'Content-Type': 'video/mp4', 'x-upsert': 'false' }, loaded => progress(Math.round(loaded / file.size * 100)));
    } else {
      const loaded = new Map<number, number>();
      const report = () => progress(Math.min(99, Math.round([...loaded.values()].reduce((a, b) => a + b, 0) / file.size * 100)));
      let urls: Record<number, string> = {};
      const urlFor = async (n: number) => {
        if (!urls[n]) {
          const batch = Array.from({ length: Math.min(50, upload.parts - n + 1) }, (_, i) => n + i);
          urls = { ...urls, ...(await socialRequest<{ urls: Record<number, string> }>(`/assets/${asset.id}/part-urls`, 'POST', { parts: batch })).urls };
        }
        return urls[n];
      };
      const sendPart = async (n: number) => {
        const blob = file.slice((n - 1) * upload.partSize, Math.min(n * upload.partSize, file.size));
        for (let attempt = 1; ; attempt++) {
          try {
            if (upload.mode === 'direct-parts') {
              await putWithProgress(await urlFor(n), blob, {}, bytes => { loaded.set(n, bytes); report(); });
            } else {
              const response = await apiFetch(`/api/social/assets/${asset.id}/parts/${n}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
              if (!response.ok) throw Object.assign(new Error((await response.json().catch(() => ({}))).error || 'Upload part failed.'), { status: response.status });
            }
            loaded.set(n, blob.size); report(); return;
          } catch (e: any) {
            loaded.set(n, 0); report();
            // A 400 from this server is a definite rejection (wrong file); anything else is worth retrying.
            if (attempt >= PART_ATTEMPTS || (upload.mode === 'server-parts' && e?.status === 400)) throw e;
            if (upload.mode === 'direct-parts' && e?.status === 403) delete urls[n];
            await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
          }
        }
      };
      let next = 1;
      await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, upload.parts) }, async () => {
        while (next <= upload.parts) await sendPart(next++);
      }));
    }
    const ready = await socialRequest<SocialAsset>(`/assets/${asset.id}/complete`, 'POST');
    progress(100);
    return ready;
  } catch (e) {
    // Free the half-finished upload so it does not use storage.
    await socialRequest(`/assets/${asset.id}/upload`, 'DELETE').catch(() => undefined);
    throw new Error(e instanceof Error && e.message ? `Video upload failed: ${e.message}` : 'Video upload failed. Check your connection and try again.');
  }
}

export interface R2Status { shared?: boolean; connected: boolean; corsReady: boolean; provider: 'r2' | 'b2'; providerLabel: string; endpoint: string; accountId: string; jurisdiction: string; bucket: string; accessKeyId: string; secretSaved: boolean; corsRules: unknown; corsAuto?: boolean }
/** Uploads a tiny file from this browser to prove the bucket's CORS rule allows this site. */
export async function testR2BrowserUpload(): Promise<R2Status> {
  const { key, url } = await socialRequest<{ key: string; url: string }>('/storage/r2/browser-test', 'POST');
  try {
    const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'browser upload test' });
    if (!response.ok) throw new Error();
  } catch { throw new Error('This browser could not upload to R2. Add the CORS rule shown below to the bucket (R2 → bucket → Settings → CORS policy), then test again.'); }
  return socialRequest<R2Status>('/storage/r2/browser-test/complete', 'POST', { key });
}
