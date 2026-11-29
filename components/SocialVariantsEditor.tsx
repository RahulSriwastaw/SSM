import React, { useState } from 'react';
import { ChevronDown, RotateCcw, Sparkles } from 'lucide-react';
import PlatformIcon from './PlatformIcon';
import ThumbnailPicker from './ThumbnailPicker';
import { contentFor, platformCaptionLimit, type SocialAccount, type SocialDraft, type SocialVariant } from '../services/socialMedia';

const localTime = (iso: string | null | undefined) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'As soon as the worker runs';

/**
 * Per-account versions of a post: each selected account can have its own title, caption,
 * YouTube tags and time. Accounts without a version use the main (shared) content.
 */
export default function SocialVariantsEditor({ draft, accounts, busy, onChange, onGenerate, compact = false }: {
  draft: SocialDraft; accounts: SocialAccount[]; busy: boolean;
  onChange: (variants: Record<string, SocialVariant> | null) => void; onGenerate: () => void; compact?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const selected = accounts.filter(a => draft.account_ids.includes(a.id));
  if (!selected.length) return null;
  const custom = selected.filter(a => draft.variants?.[a.id]).length;
  const update = (id: string, patch: Partial<SocialVariant> | null) => {
    const next = { ...(draft.variants || {}) };
    if (patch === null) delete next[id]; else next[id] = { ...(next[id] || {}), ...patch };
    onChange(Object.keys(next).length ? next : null);
  };

  return (
    <div className="panel p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">Per-account content</p>
          <p className="text-xs text-ink-3">{custom ? `${custom} of ${selected.length} accounts have their own title / description / tags.` : 'All accounts use the same content. AI can write a unique SEO version for each.'}</p>
        </div>
        <div className="flex gap-2">
          {custom > 0 && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { if (window.confirm('Remove all per-account versions? Every account will use the main content.')) onChange(null); }}><RotateCcw />Use same for all</button>}
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || (!draft.title && !draft.caption && !draft.transcript)} onClick={onGenerate}><Sparkles className="text-accent" />{custom ? 'Rewrite with AI' : 'Write unique versions with AI'}</button>
        </div>
      </div>
      <div className={`space-y-1.5 ${compact ? 'max-h-72 overflow-auto pr-1' : ''}`}>
        {selected.map(account => {
          const own = contentFor(draft, account.id), limit = platformCaptionLimit(account.platform, !!draft.asset_id), isOpen = open === account.id;
          const titleLimit = account.platform === 'youtube' ? 100 : 200;
          return (
            <div key={account.id} className={`rounded-lg border ${own.custom ? 'border-accent/35 bg-accent/[0.04]' : 'border-line'}`}>
              <button type="button" className="w-full flex items-center gap-2.5 p-2.5 text-left" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : account.id)}>
                <PlatformIcon platform={account.platform} size={22} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm font-medium"><span className="truncate">{account.name}</span><span className={`badge h-5 text-[10.5px] ${own.custom ? 'badge-accent' : 'badge-neutral'}`}>{own.custom ? 'Own version' : 'Shared'}</span></span>
                  <span className="block text-xs text-ink-3 truncate">{own.title || 'No title'} · {when(own.scheduled_at)}</span>
                </span>
                <ChevronDown className={`w-4 h-4 text-ink-3 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
              </button>
              {isOpen && (
                <div className="px-3 pb-3 space-y-2.5">
                  <label className="block"><span className="field-label">Title</span><input className="input" maxLength={titleLimit} disabled={busy} value={own.title} onChange={e => update(account.id, { title: e.target.value })} /><span className={`text-xs ${own.title.length > titleLimit ? 'text-danger' : 'text-ink-3'}`}>{own.title.length} / {titleLimit}</span></label>
                  <label className="block"><span className="field-label">Description / caption</span><textarea className="textarea min-h-28" disabled={busy} value={own.caption} onChange={e => update(account.id, { caption: e.target.value })} /><span className={`text-xs ${own.caption.length > limit ? 'text-danger' : 'text-ink-3'}`}>{own.caption.length.toLocaleString()} / {limit.toLocaleString()}</span></label>
                  {account.platform === 'youtube' && <label className="block"><span className="field-label">YouTube tags (comma separated)</span><input key={(own.youtube_tags || []).join('|')} className="input" disabled={busy} defaultValue={(own.youtube_tags || []).join(', ')} onBlur={e => update(account.id, { youtube_tags: e.target.value.split(',').map(t => t.trim()).filter(Boolean) })} /></label>}
                  {draft.asset_id && account.platform !== 'discord' && <div><span className="field-label">Thumbnail for this account</span><ThumbnailPicker compact thumbnailId={draft.variants?.[account.id]?.thumbnail_id ?? null} assetId={draft.asset_id} busy={busy} onChange={thumbnail_id => update(account.id, { thumbnail_id })} />{!draft.variants?.[account.id]?.thumbnail_id && <span className="text-xs text-ink-3">{draft.thumbnail_id ? 'Uses the post’s custom thumbnail.' : 'Uses the platform’s default frame.'}</span>}</div>}
                  <label className="block"><span className="field-label">Time for this account (optional)</span><input type="datetime-local" className="input" disabled={busy} value={localTime(draft.variants?.[account.id]?.scheduled_at)} onChange={e => update(account.id, { scheduled_at: e.target.value ? new Date(e.target.value).toISOString() : null })} /><span className="text-xs text-ink-3">Empty = main schedule time.</span></label>
                  {own.custom && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => update(account.id, null)}><RotateCcw />Use shared content for this account</button>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
