import React, { useEffect, useRef, useState } from 'react';
import { Film, ImagePlus, Loader2, X } from 'lucide-react';
import { socialRequest } from '../services/socialApi';
import { THUMBNAIL_MAX_BYTES, THUMBNAIL_SMALL_MAX_BYTES } from '../services/socialMedia';

const previews = new Map<string, { url: string; expires: number }>();
async function previewOf(path: string) {
  const hit = previews.get(path);
  if (hit && hit.expires > Date.now()) return hit.url;
  const { url } = await socialRequest<{ url: string }>(path);
  previews.set(path, { url, expires: Date.now() + 8 * 60000 });
  return url;
}

/** Draws a picture into a JPEG no larger than maxW×maxH and maxBytes (lowering quality as needed). */
async function toJpeg(source: CanvasImageSource, width: number, height: number, maxW: number, maxH: number, maxBytes: number) {
  const scale = Math.min(1, maxW / width, maxH / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.92, 0.85, 0.75, 0.65, 0.5, 0.4]) {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size <= maxBytes) return { blob, width: canvas.width, height: canvas.height };
  }
  throw new Error('This image is too detailed to fit the size limit. Try a simpler image.');
}
const base64 = (blob: Blob) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsDataURL(blob); });

/** Makes the YouTube-size image (≤ 1280×720, ≤ 2 MB) and the Telegram copy (≤ 320 px, ≤ 200 KB), then saves both. */
async function saveThumbnail(source: CanvasImageSource, width: number, height: number, name: string) {
  // Longest side up to 1280 px, so vertical (9:16) videos keep a sharp 720×1280 cover too.
  const main = await toJpeg(source, width, height, 1280, 1280, THUMBNAIL_MAX_BYTES);
  const small = await toJpeg(source, width, height, 320, 320, THUMBNAIL_SMALL_MAX_BYTES);
  return socialRequest<{ id: string }>('/thumbnails', 'POST', { name, image: await base64(main.blob), small: await base64(small.blob), width: main.width, height: main.height });
}

/**
 * Custom thumbnail for a post (or one account's version): upload an image or pick a frame
 * from the video. It is sent with the video to YouTube, Facebook, Instagram, Telegram and LinkedIn.
 */
export default function ThumbnailPicker({ thumbnailId, assetId, onChange, busy = false, compact = false, inheritedLabel }: {
  thumbnailId: string | null | undefined; assetId: string | null; onChange: (id: string | null) => void;
  busy?: boolean; compact?: boolean; inheritedLabel?: string;
}) {
  const [url, setUrl] = useState('');
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const [frames, setFrames] = useState<{ src: string; canvas: HTMLCanvasElement }[] | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setUrl('');
    if (thumbnailId) previewOf(`/thumbnails/${thumbnailId}/preview`).then(setUrl).catch(() => setUrl(''));
  }, [thumbnailId]);

  async function run(label: string, fn: () => Promise<void>) {
    setWorking(label); setError('');
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); } finally { setWorking(''); }
  }
  const upload = (picked: File) => run('Saving thumbnail', async () => {
    if (!/^image\/(jpeg|png|webp)$/.test(picked.type)) throw new Error('Choose a JPG, PNG or WebP image.');
    if (picked.size > 20 * 1024 * 1024) throw new Error('Choose an image up to 20 MB.');
    const bitmap = await createImageBitmap(picked);
    const saved = await saveThumbnail(bitmap, bitmap.width, bitmap.height, picked.name);
    bitmap.close(); onChange(saved.id);
  });
  // Grabs 8 evenly spaced frames from the video (read through a short-lived link).
  const pickFrames = () => run('Reading video frames', async () => {
    if (!assetId) throw new Error('Add a video first.');
    const src = await previewOf(`/assets/${assetId}/preview`);
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous'; video.muted = true; video.preload = 'auto'; video.src = src;
    await new Promise<void>((resolve, reject) => { video.onloadedmetadata = () => resolve(); video.onerror = () => reject(new Error('The video could not be loaded.')); });
    const shots: { src: string; canvas: HTMLCanvasElement }[] = [];
    for (let i = 0; i < 8; i++) {
      setWorking(`Reading frame ${i + 1} of 8`);
      await new Promise<void>((resolve, reject) => { video.onseeked = () => resolve(); video.onerror = () => reject(new Error('The video could not be read.')); video.currentTime = Math.max(0.1, video.duration * (0.06 + i * 0.12)); });
      const scale = Math.min(1, 1280 / video.videoWidth, 1280 / video.videoHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
      try { shots.push({ src: canvas.toDataURL('image/jpeg', 0.6), canvas }); }
      catch { throw new Error('Frames cannot be read from this storage. Upload an image instead (or re-test direct upload in Video storage).'); }
    }
    video.removeAttribute('src'); video.load();
    setFrames(shots);
  });
  const chooseFrame = (canvas: HTMLCanvasElement) => run('Saving thumbnail', async () => {
    const saved = await saveThumbnail(canvas, canvas.width, canvas.height, 'video-frame.jpg');
    setFrames(null); onChange(saved.id);
  });
  const disabled = busy || !!working;

  return (
    <div className="space-y-2">
      <div className={`flex gap-3 ${compact ? 'items-center' : 'items-start'}`}>
        <div className={`relative aspect-video rounded-lg overflow-hidden bg-canvas border border-line shrink-0 ${compact ? 'w-24' : 'w-40'}`}>
          {url ? <img src={url} alt="Custom thumbnail" className="absolute inset-0 w-full h-full object-cover" />
            : <div className="absolute inset-0 flex flex-col items-center justify-center text-ink-3 text-[10.5px] text-center px-1">{working ? <Loader2 className="w-4 h-4 animate-spin text-accent" /> : <ImagePlus className="w-4 h-4" />}{!working && !compact && <span className="mt-1">{inheritedLabel || 'Platform default'}</span>}</div>}
        </div>
        <div className="min-w-0 space-y-1.5">
          {!compact && <p className="text-xs text-ink-3">{thumbnailId ? 'Custom thumbnail — uploaded with the video.' : inheritedLabel ? `Uses ${inheritedLabel.toLowerCase()}.` : 'No custom thumbnail: each platform picks its own frame.'}</p>}
          <div className="flex flex-wrap gap-1.5">
            <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
            <button type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={() => file.current?.click()}><ImagePlus />Upload image</button>
            {assetId && <button type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={() => void pickFrames()}><Film />Pick from video</button>}
            {thumbnailId && <button type="button" className="btn btn-ghost btn-xs" disabled={disabled} onClick={() => onChange(null)}><X />Remove</button>}
          </div>
          {working && <p className="text-xs text-ink-3 flex items-center gap-1.5" role="status"><Loader2 className="w-3 h-3 animate-spin" />{working}…</p>}
          {error && <p className="text-xs text-danger" role="alert">{error}</p>}
        </div>
      </div>
      {frames && (
        <div className="panel p-2.5">
          <div className="flex items-center justify-between mb-2"><p className="text-xs font-semibold">Choose a frame</p><button type="button" className="btn btn-ghost btn-xs btn-icon" aria-label="Close frames" onClick={() => setFrames(null)}><X /></button></div>
          <div className="grid grid-cols-4 gap-1.5">
            {frames.map((f, i) => <button key={i} type="button" disabled={disabled} onClick={() => void chooseFrame(f.canvas)} className="aspect-video rounded-md overflow-hidden border border-line hover:border-accent focus-visible:border-accent"><img src={f.src} alt={`Frame ${i + 1}`} className="w-full h-full object-cover" /></button>)}
          </div>
        </div>
      )}
      {!compact && <p className="text-[11px] text-ink-3">YouTube needs a phone-verified channel for custom thumbnails · Instagram covers need cloud video storage · Discord has no thumbnails.</p>}
    </div>
  );
}
