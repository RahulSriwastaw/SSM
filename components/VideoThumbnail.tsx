import React, { useEffect, useRef, useState } from 'react';
import { Play, Video } from 'lucide-react';
import { socialRequest } from '../services/socialApi';

// Preview links are short-lived (10 minutes); reuse them for a little less than that.
const links = new Map<string, { url: string; expires: number }>();
async function previewUrl(assetId: string) {
  const cached = links.get(assetId);
  if (cached && cached.expires > Date.now()) return cached.url;
  const { url } = await socialRequest<{ url: string }>(`/assets/${assetId}/preview`);
  links.set(assetId, { url, expires: Date.now() + 8 * 60000 });
  return url;
}
const duration = (s: number) => !Number.isFinite(s) ? '' : s >= 3600
  ? `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * A video's own frame as its thumbnail, with its length. It loads only when the card scrolls
 * into view and reads just the start of the file (metadata + one frame), not the whole video.
 * Hovering plays a silent preview.
 */
export default function VideoThumbnail({ assetId, className = '' }: { assetId: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [length, setLength] = useState('');

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      setState('loading');
      previewUrl(assetId).then(setUrl).catch(() => setState('error'));
    }, { rootMargin: '200px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [assetId]);

  return (
    <div ref={box} className={`relative aspect-video rounded-lg overflow-hidden bg-canvas group/thumb ${className}`}
      onMouseEnter={() => { if (state === 'ready') void video.current?.play().catch(() => undefined); }}
      onMouseLeave={() => { const v = video.current; if (v && state === 'ready') { v.pause(); v.currentTime = Math.min(1, (v.duration || 2) / 2); } }}>
      {url && state !== 'error' && (
        <video ref={video} src={`${url}#t=1`} preload="metadata" muted playsInline loop
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${state === 'ready' ? 'opacity-100' : 'opacity-0'}`}
          onLoadedMetadata={e => setLength(duration(e.currentTarget.duration))}
          onLoadedData={() => setState('ready')}
          onError={() => setState('error')} />
      )}
      {state !== 'ready' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Video className={`w-8 h-8 text-accent/70 ${state === 'loading' ? 'animate-pulse' : ''}`} />
        </div>
      )}
      {state === 'ready' && <span className="absolute left-2 bottom-2 w-7 h-7 rounded-full bg-black/60 text-white flex items-center justify-center pointer-events-none transition-opacity group-hover/thumb:opacity-0"><Play className="w-3.5 h-3.5 ml-0.5" /></span>}
      {length && <span className="absolute right-2 bottom-2 px-1.5 py-0.5 rounded bg-black/70 text-white text-[11px] font-semibold tabular-nums pointer-events-none">{length}</span>}
    </div>
  );
}
