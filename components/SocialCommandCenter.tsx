import React, { useEffect, useRef, useState } from 'react';
import { Activity, ArrowUp, CalendarClock, CheckCircle2, FileText, Layers, Link2, Loader2, Mic, Paperclip, Send, Settings2, Sparkles, Video, X } from 'lucide-react';
import PlatformIcon from './PlatformIcon';
import ThumbnailPicker from './ThumbnailPicker';
import YouTubeTags from './YouTubeTags';
import { normalizeYoutubeTags, youtubeTagsLength } from '../services/socialMedia';
import YouTubeAudience from './YouTubeAudience';
import type { SocialDraft, SocialPlatform, SocialSnapshot, SocialVariant } from '../services/socialMedia';
import SocialVariantsEditor from './SocialVariantsEditor';

export interface SocialChatTurn { role: 'user' | 'assistant'; text: string; postId?: string }
export interface SocialCommandPlan {
  youtube_made_for_kids?: boolean | null;
  youtube_tags?: string[] | null;
  reply: string; title: string; caption: string; account_ids: string[]; scheduled_at: string | null;
  action?: 'draft' | 'schedule' | 'status' | 'connect'; connect_platform?: SocialPlatform | null; blockers?: string[];
  variants?: Record<string, SocialVariant> | null; per_account?: boolean;
}
export interface AiModelOption { id: string; label: string; available: boolean }
interface Props {
  aiModel?: string; aiModels?: AiModelOption[]; onAiModel?: (id: string) => void;
  data: SocialSnapshot; draft: SocialDraft; busy: string; progress: number; instruction: string;
  onInstruction: (text: string) => void; turns: SocialChatTurn[]; onSend: () => void;
  onFiles: (files: FileList | null) => void; onReview: () => void; onSchedule: (value: string | null) => void; onSave: () => void;
  onAccounts: () => void; onEditor: () => void; onQueue: () => void; onRemoveVideo: () => void;
  onVoice: () => void; voice: boolean; voiceSupported: boolean; plan: SocialCommandPlan | null;
  stagedVideoName?: string;
  onTags?: (value: string[] | null) => void;
  onGenerateTags?: () => void;
  onAudience?: (value: boolean | null) => void;
  onVariants?: (value: Record<string, SocialVariant> | null) => void;
  onGenerateVariants?: () => void;
  onThumbnail?: (id: string | null) => void;
}
export default function SocialCommandCenter(props: Props) {
  const { data, draft, busy, turns, plan } = props;
  const end = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [turns.length, busy]);
  const accounts = data.accounts.filter(a => a.active);
  const asset = data.assets.find(a => a.id === draft.asset_id);
  const selected = accounts.filter(a => draft.account_ids.includes(a.id));
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const expired = !!draft.scheduled_at && Date.parse(draft.scheduled_at) <= now;
  const approvalPlan = plan && plan.action !== 'status' && plan.action !== 'connect';
  const hasYoutube = selected.some(a => a.platform === 'youtube');
  const tagsValid = youtubeTagsLength(normalizeYoutubeTags(draft.youtube_tags, Infinity)) <= 500;
  const canRun = tagsValid && (!hasYoutube || typeof draft.youtube_made_for_kids === 'boolean') && !expired && !!approvalPlan && !!draft.title && !!(draft.caption || draft.asset_id) && data.setup.database && data.setup.encryption && data.setup.scheduler && selected.length > 0 && !plan?.blockers?.length;
  const examples: { icon: typeof Sparkles; title: string; text: string }[] = [
    // Clicking a card puts this full instruction in the message box, where it can be edited before sending.
    { icon: FileText, title: 'Caption from transcript', text: 'Using only the attached transcript as the source, write a Hindi caption for this video: a 1–2 line keyword-rich hook, a short factual summary of the key points, a clear call to action, and 5–10 relevant hashtags on the last line. Also write an SEO title (main keyword first, maximum 90 characters) and 8–15 YouTube search tags. Do not invent facts. Keep the selected channels and schedule unchanged.' },
    { icon: Layers, title: 'Unique copy per account', text: 'Select all my connected accounts and write a separate, unique version for each account: its own SEO title, a description/caption suited to that platform, relevant hashtags, and YouTube search tags for YouTube channels. Do not repeat the same wording across accounts and use only facts from the source. Skip YouTube and Instagram if there is no video. Schedule the accounts 10 minutes apart, starting 15 minutes from now.' },
    { icon: CalendarClock, title: 'Schedule a post', text: 'Schedule this post on my connected Telegram channel for tomorrow at 7:00 PM in my time zone. Keep the current title and caption. If there is no caption yet, write a short Hindi caption with 3–5 hashtags from the source text.' },
    { icon: Send, title: 'Post everywhere now', text: 'Publish this post now on all my connected accounts. Skip any channel that cannot accept it (for example YouTube or Instagram when there is no video) and tell me which channels were skipped and why. Keep the caption within the strictest character limit of the selected platforms.' },
    { icon: Activity, title: 'Check the queue', text: 'Show the status of my publishing queue: how many posts are queued, processing, published, failed or uncertain, and which ones need my attention.' },
  ];
  const textarea = useRef<HTMLTextAreaElement>(null);
  // Grow the message box with its content (up to ~8 lines).
  useEffect(() => { const el = textarea.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 220)}px`; } }, [props.instruction]);

  return <div className="grid xl:grid-cols-[minmax(0,1fr)_300px] gap-6 items-start">
    <section className="rounded-[28px] border border-line bg-white/[0.025] backdrop-blur-xl overflow-hidden flex flex-col h-[calc(100vh-11rem)] min-h-[560px]" aria-label="AI Command Center">
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5" aria-live="polite" aria-label="Command conversation">
        {!turns.length && <div className="max-w-2xl mx-auto pt-6 sm:pt-16 text-center flex flex-col items-center [&_.flex-wrap]:justify-center">
          <div className="flex items-center gap-3 mb-3"><span className="w-10 h-10 rounded-2xl aurora-bg text-on-accent flex items-center justify-center"><Sparkles className="w-5 h-5" /></span><span className="badge badge-accent">Hindi + English · voice</span></div>
          <h2 className="text-3xl sm:text-4xl font-display font-semibold tracking-[-0.03em] leading-tight">What shall we <span className="font-serif-italic aurora-text text-[1.1em]">publish</span> today?</h2>
          <p className="text-sm text-ink-3 mt-2 leading-relaxed">Attach a video or transcript and describe what you need in your own words. AI prepares the caption, channels and time — you approve with one click.</p>
          {/* Titles only; the full instruction appears in the message box when a card is clicked. */}
          <div className="flex flex-wrap gap-2 mt-6">{examples.map(({ icon: Icon, title, text }) => <button disabled={!!busy} key={title} onClick={() => { props.onInstruction(text); textarea.current?.focus(); }} className="rounded-full border border-line bg-white/[0.045] backdrop-blur-xl h-10 px-4 text-[13px] font-medium text-ink-2 hover:text-ink hover:border-accent/50 transition-colors flex gap-2 items-center">
            <Icon className="w-4 h-4 text-accent shrink-0" />{title}
          </button>)}</div>
        </div>}
        {turns.map((turn, index) => <div key={index} className={`flex gap-3 ${turn.role === 'user' ? 'justify-end' : ''}`}>
          {turn.role === 'assistant' && <span className="w-7 h-7 rounded-lg bg-accent/15 text-accent flex items-center justify-center shrink-0"><Sparkles className="w-4 h-4" /></span>}
          <div className={`max-w-[90%] rounded-2xl px-4 py-3 text-sm whitespace-pre-wrap leading-relaxed ${turn.role === 'user' ? 'bg-accent/15 border border-accent/20' : 'bg-surface-2 border border-line'}`}>{turn.text}{turn.postId && <div className="mt-3 space-y-2">{data.deliveries.filter(d => d.post_id === turn.postId).map(d => <div key={d.id} className="text-xs"><strong>{data.accounts.find(a => a.id === d.account_id)?.name || 'Channel'}: {d.status}</strong>{d.error && <p className="text-danger">{d.error}</p>}{d.published_url && <a className="text-accent ml-2" href={d.published_url} target="_blank" rel="noreferrer">View post</a>}</div>)}<button className="btn btn-secondary btn-sm" onClick={props.onQueue}>View activity</button></div>}</div>
        </div>)}
        {approvalPlan && <section className="rounded-2xl border border-accent/40 bg-accent/5 p-4 space-y-3" aria-label="Approve publishing plan">
          <h3 className="font-semibold">Ready for your approval</h3>
          <p className="text-sm font-medium">{draft.title}</p>
          {(asset || props.stagedVideoName) && <p className="text-xs text-ink-3">Video: {asset?.name || props.stagedVideoName}</p>}
          {asset && props.onThumbnail && <div><p className="field-label">Custom thumbnail</p><ThumbnailPicker compact thumbnailId={draft.thumbnail_id} assetId={asset.id} busy={!!busy} onChange={props.onThumbnail} /></div>}
          <p className="text-sm whitespace-pre-wrap max-h-48 overflow-auto">{draft.caption || '(Video without caption)'}</p>
          <p className="text-xs">Channels: {selected.map(a => a.name).join(', ') || 'No channel selected'}</p>
          {selected.length > 1 && props.onVariants && <SocialVariantsEditor compact draft={draft} accounts={accounts} busy={!!busy} onChange={props.onVariants} onGenerate={() => props.onGenerateVariants?.()} />}
          {hasYoutube && <YouTubeTags value={draft.youtube_tags} disabled={!!busy} onChange={value => props.onTags?.(value)} onGenerate={props.onGenerateTags} />}
          {hasYoutube && <YouTubeAudience value={draft.youtube_made_for_kids} disabled={!!busy} onChange={value => props.onAudience?.(value)} />}
          <p className="text-xs">When: {draft.scheduled_at ? new Date(draft.scheduled_at).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }) : 'As soon as the worker runs'} · {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
          <label className="block text-xs">Change time (optional)<input aria-label="Plan schedule time" type="datetime-local" className="input mt-1" disabled={!!busy} value={draft.scheduled_at ? (() => { const d = new Date(draft.scheduled_at); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); })() : ''} onChange={e => { if (e.target.value) props.onSchedule(new Date(e.target.value).toISOString()); }} /></label>
          {expired && <p role="alert" className="text-xs text-warning">This time has passed. Choose a future time above, then approve.</p>}
          {plan.blockers?.map((b, i) => <p key={i} className="text-xs text-warning">{b}</p>)}
          <div className="flex flex-wrap gap-2"><button className="btn btn-primary" disabled={!!busy || !canRun} onClick={props.onReview}><CheckCircle2 className="w-4 h-4" />{busy === 'Scheduling post' ? 'Scheduling…' : draft.scheduled_at ? 'Approve & schedule' : 'Approve & publish'}</button><button className="btn btn-secondary" disabled={!!busy} onClick={props.onEditor}>Edit details</button></div>
          <p className="text-xs text-ink-3">One approval saves this plan to the publishing queue. No further message needed.</p>
        </section>}
        {busy && <p className="text-xs text-accent flex gap-2 items-center" role="status"><Loader2 className="w-4 h-4 animate-spin" />{busy}{busy === 'Uploading video' ? ` · ${props.progress}%` : '…'}</p>}
        <div ref={end} />
      </div>
      {/* Composer: always visible at the bottom; files can be dropped anywhere on it */}
      <div className="p-3 sm:p-5 max-w-3xl w-full mx-auto" onDragOver={e => { e.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); setDragging(false); if (!busy) props.onFiles(e.dataTransfer.files); }}>
        <form onSubmit={e => { e.preventDefault(); props.onSend(); }} className={`rounded-3xl border bg-white/[0.05] backdrop-blur-xl transition-colors ${dragging ? 'border-accent ring-2 ring-accent/25' : 'border-line-strong focus-within:border-accent'}`}>
          {(asset || props.stagedVideoName || draft.transcript) && <div className="flex flex-wrap gap-2 px-3 pt-3">{(asset || props.stagedVideoName) && <span className="badge badge-info max-w-full"><Video className="w-3 h-3" /><span className="truncate max-w-60">{asset?.name || props.stagedVideoName}{!asset ? ' · ready to upload' : ''}</span><button type="button" aria-label="Remove attached video" disabled={!!busy} onClick={props.onRemoveVideo}><X className="w-3 h-3" /></button></span>}{draft.transcript && <span className="badge badge-neutral"><FileText className="w-3 h-3" />Transcript · {draft.transcript.length.toLocaleString()} chars</span>}</div>}
          <textarea ref={textarea} rows={2} aria-label="Message AI Command Center" className="w-full resize-none bg-transparent px-4 pt-3 pb-1 text-sm leading-relaxed text-ink placeholder:text-[#6B7385] outline-none" value={props.instruction} maxLength={3000} disabled={!!busy}
            onChange={e => props.onInstruction(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches)) { e.preventDefault(); if (!busy && props.instruction.trim()) props.onSend(); } }}
            placeholder={dragging ? 'Drop video or transcript files here…' : 'e.g. Post this video on all my Facebook pages tomorrow at 7 PM with a Hindi caption and hashtags…'} />
          <div className="flex items-center gap-1.5 px-2 pb-2">
            <input ref={fileInput} className="sr-only" type="file" multiple accept="video/mp4,.mp4,.txt,.srt,.vtt,.md" disabled={!!busy} onChange={e => { props.onFiles(e.target.files); e.target.value = ''; }} />
            <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => fileInput.current?.click()} title="Attach MP4 (up to 2 GB) or TXT / SRT / VTT / MD"><Paperclip className="w-4 h-4" /><span className="hidden sm:inline">Attach</span></button>
            <button type="button" className={`btn btn-ghost btn-sm ${props.voice ? 'text-danger' : ''}`} disabled={!!busy || !props.voiceSupported} title={props.voiceSupported ? 'Speak a Hindi command' : 'Voice input is not supported by this browser'} onClick={props.onVoice}><Mic className="w-4 h-4" /><span className="hidden sm:inline">{props.voice ? 'Stop' : 'Voice'}</span></button>
            {!!props.aiModels?.length && props.onAiModel && <label className="flex items-center gap-1 text-xs text-ink-3" title="AI model used for this conversation"><Sparkles className="w-3.5 h-3.5 text-accent" /><span className="sr-only">AI model</span>
              <select aria-label="AI model" className="select h-8 py-0 text-xs w-auto max-w-44" disabled={!!busy} value={props.aiModel || 'auto'} onChange={e => props.onAiModel!(e.target.value)}>
                {props.aiModels.map(o => <option key={o.id} value={o.id} disabled={!o.available}>{o.label}{o.available ? '' : ' — no key'}</option>)}
              </select></label>}
            <span className="text-[11px] text-ink-3 ml-1 hidden lg:inline">{props.voice ? 'Listening in Hindi…' : 'Enter to send · Shift+Enter for a new line'}</span>
            <button className="btn btn-primary btn-icon ml-auto !w-11 !h-11 !rounded-2xl" disabled={!!busy || !props.instruction.trim() || props.voice} aria-label="Send command" title="Send"><ArrowUp className="!w-5 !h-5" /></button>
          </div>
        </form>
      </div>
    </section>

    {/* Work plan: what will be published, where and when */}
    <aside className="space-y-4 xl:sticky xl:top-20">
      <section className="card overflow-hidden rounded-[24px]">
        <div className="px-4 py-3 border-b border-line flex items-center justify-between gap-2"><h2 className="font-semibold text-sm">Work plan</h2><button aria-label="Open in post editor" title="Open in post editor" className="btn btn-ghost btn-xs btn-icon" onClick={props.onEditor}><Settings2 /></button></div>
        {draft.title || draft.caption ? <div className="p-4 space-y-4">
          <div><p className="field-label">Post</p><h3 className="text-sm font-semibold leading-snug">{draft.title || 'Untitled post'}</h3><p className="text-xs whitespace-pre-wrap text-ink-3 mt-1.5 max-h-32 overflow-auto leading-relaxed">{draft.caption || 'Caption not prepared yet.'}</p></div>
          {(asset || props.stagedVideoName) && <div><p className="field-label">Video</p><p className="text-xs flex items-center gap-1.5 text-ink-2"><Video className="w-3.5 h-3.5 shrink-0" /><span className="truncate">{asset?.name || props.stagedVideoName}</span></p></div>}
          <div><p className="field-label">Channels · {selected.length}</p>{selected.length ? <div className="flex flex-wrap gap-1.5">{selected.slice(0, 8).map(a => <span key={a.id} className="badge badge-neutral max-w-full" title={a.name}><PlatformIcon platform={a.platform} size={13} /><span className="truncate max-w-28">{a.name}</span>{draft.variants?.[a.id] && <span className="text-accent" title="Own version">•</span>}</span>)}{selected.length > 8 && <span className="badge badge-neutral">+{selected.length - 8} more</span>}</div> : <p className="text-xs text-ink-3">Not chosen yet</p>}</div>
          <div><p className="field-label">When</p><p className="text-xs text-ink-2 flex items-center gap-1.5"><CalendarClock className="w-3.5 h-3.5" />{draft.scheduled_at ? new Date(draft.scheduled_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'As soon as approved'}{draft.variants && Object.values(draft.variants).some(v => v.scheduled_at) ? ' · per-account times' : ''}</p></div>
          {plan?.blockers?.map((b, i) => <p key={i} className="text-xs text-warning">{b}</p>)}
          <div className="space-y-2 pt-1"><button className="btn btn-primary w-full" disabled={!!busy || !canRun} onClick={props.onReview}><CheckCircle2 className="w-4 h-4" />{draft.scheduled_at ? 'Approve & schedule' : 'Approve & publish'}</button><button className="btn btn-secondary btn-sm w-full" disabled={!!busy || !data.setup.database} onClick={props.onSave}>Save as draft</button></div>
        </div> : <div className="p-4"><p className="text-xs text-ink-3 leading-relaxed">The caption, channels and time that AI prepares will appear here. You can change them anytime in the Post editor.</p>
          <div className="mt-4 space-y-1.5 text-xs text-ink-3"><p className="flex items-center gap-2"><Link2 className="w-3.5 h-3.5" />{accounts.length} connected channel{accounts.length === 1 ? '' : 's'}</p></div>
          <div className="mt-4 grid grid-cols-2 gap-2"><button className="btn btn-secondary btn-sm" onClick={props.onAccounts}><Link2 />Accounts</button><button className="btn btn-secondary btn-sm" onClick={props.onQueue}><CalendarClock />Activity</button></div>
        </div>}
      </section>
    </aside>
  </div>;
}
