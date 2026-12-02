import React, { useEffect, useRef, useState } from 'react';
import { FileText, CalendarClock, CheckCircle2, Pencil, Trash2, ChevronDown, ChevronRight, PanelLeftClose, PanelLeftOpen, ExternalLink, FolderPlus, FolderOpen, Link2, Loader2, Plus, RefreshCw, Save, Send, Share2, Sparkles, Upload, Video, X, AlertCircle } from 'lucide-react';
import { emptySocialDraft, socialCaptionLimit, SOCIAL_MAX_VIDEO_BYTES, SOCIAL_PLATFORMS, validateSocialPublish, type SocialDraft, type SocialSnapshot, type SocialPost, type SocialAccount, type SocialAsset, type SocialPlatform, type SocialVariant, contentFor } from '../services/socialMedia';
import { loadSocialWorkspace, saveSocialPost, socialRequest, uploadSocialVideo } from '../services/socialApi';
import MetaAppSettings, { type MetaSetupStatus } from './MetaAppSettings';
import PlatformIcon from './PlatformIcon';
import R2StorageSettings from './R2StorageSettings';
import SocialVariantsEditor from './SocialVariantsEditor';
import VideoThumbnail from './VideoThumbnail';
import ThumbnailPicker from './ThumbnailPicker';
import ChannelPicker from './ChannelPicker';
import MetaAccountPicker, { type MetaConnectionChoices } from './MetaAccountPicker';
import YouTubeTags from './YouTubeTags';
import YouTubeAudience, { youtubeAudienceLabel } from './YouTubeAudience';
import SocialCommandCenter, { type SocialChatTurn, type SocialCommandPlan, type AiModelOption } from './SocialCommandCenter';
import { apiFetch } from '../services/apiClient';

const initial: SocialSnapshot = { accounts: [], folders: [], assets: [], posts: [], deliveries: [], setup: { database: false, encryption: false, scheduler: false } };
const inputTime = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'As soon as the worker runs';
const sizeLabel = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
type View = 'command' | 'compose' | 'library' | 'queue' | 'accounts';
type Plan = SocialCommandPlan;

export default function SocialMediaManager() {
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>('command');
  const [turns, setTurns] = useState<SocialChatTurn[]>([]);
  const [stagedVideo, setStagedVideo] = useState<File | null>(null);
  const [draft, setDraft] = useState<SocialDraft>(emptySocialDraft);
  const [draftId, setDraftId] = useState<string>();
  const [saved, setSaved] = useState(JSON.stringify(emptySocialDraft()));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [folderName, setFolderName] = useState('');
  const [libraryFolder, setLibraryFolder] = useState('all');
  // Remembered per browser: whether the folder list and a folder's default channels are open.
  const [showFolders, setShowFolders] = useRememberedFlag('social.showFolders', true);
  const [showDefaults, setShowDefaults] = useRememberedFlag('social.showFolderDefaults', false);
  const [queueFilter, setQueueFilter] = useState('all');
  const [accountForm, setAccountForm] = useState({ name: '', token: '', channel: '' });
  const [editingAccount, setEditingAccount] = useState<SocialAccount | null>(null);
  const [reconnectId, setReconnectId] = useState<string | null>(null);
  const [showConnect, setShowConnect] = useState(false);
  const [discordForm, setDiscordForm] = useState<{ name: string; webhook: string } | null>(null);
  const [editingVideo, setEditingVideo] = useState<{ id: string; name: string; folder_id: string | null; transcript_name: string | null; transcript: string; transcriptChanged: boolean } | null>(null);
  function openVideoEditor(a: SocialAsset) {
    setError(''); setEditingVideo({ id: a.id, name: a.name.replace(/\.mp4$/i, ''), folder_id: a.folder_id, transcript_name: a.transcript_name || null, transcript: '', transcriptChanged: false });
    if (a.transcript_name) socialRequest<{ name: string | null; text: string }>(`/assets/${a.id}/transcript`).then(t => setEditingVideo(v => v && v.id === a.id && !v.transcriptChanged ? { ...v, transcript: t.text } : v)).catch(e => setError(e instanceof Error ? e.message : 'Could not load the transcript.'));
  }
  async function pickTranscriptFile(file?: File) {
    if (!file) return;
    if (!/\.(txt|srt|vtt|md)$/i.test(file.name) || file.size > 240000) { setError('Choose a TXT, SRT, VTT or MD file up to 240 KB.'); return; }
    const text = await file.text();
    if (text.length > 60000) { setError('Transcript must be up to 60,000 characters.'); return; }
    setError(''); setEditingVideo(v => v ? { ...v, transcript: text, transcript_name: file.name, transcriptChanged: true } : v);
  }
  function useAssetInPost(a: SocialAsset) {
    if (dirty && !window.confirm('Replace your current unsaved draft with a new post for this video?')) return;
    void action('Opening post', async () => {
      const folder = data.folders.find(f => f.id === a.folder_id);
      const transcript = a.transcript_name ? (await socialRequest<{ text: string }>(`/assets/${a.id}/transcript`)).text : '';
      const next = { ...emptySocialDraft(), title: a.name.replace(/\.mp4$/i, ''), transcript, asset_id: a.id, folder_id: a.folder_id, account_ids: folder?.account_ids.filter(id => activeAccounts.some(ac => ac.id === id)) || [] };
      setDraft(next); setDraftId(undefined); setSaved(JSON.stringify(emptySocialDraft())); setPlan(null); setView('compose');
    });
  }
  const [metaTokenForm, setMetaTokenForm] = useState<{ token: string; facebook: boolean; instagram: boolean } | null>(null);
  const [showMetaToken, setShowMetaToken] = useState(false);
  const [metaChoices, setMetaChoices] = useState<MetaConnectionChoices | null>(null);
  const [metaSelected, setMetaSelected] = useState<string[]>([]);
  const [savedMeta, setSavedMeta] = useState<MetaSetupStatus | null>(null);
  const [metaSetup, setMetaSetup] = useState<MetaSetupStatus | null>(null);
  const [pendingMetaPlatform, setPendingMetaPlatform] = useState<'facebook' | 'instagram' | null>(null);
  const [instruction, setInstruction] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [editingSchedule, setEditingSchedule] = useState<SocialPost | null>(null);
  const [editVideo, setEditVideo] = useState<File | null>(null);
  const [review, setReview] = useState(false);
  const [progress, setProgress] = useState(0);
  const [voice, setVoice] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const recognition = useRef<any>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  // AI model for the Command Center (remembered in this browser).
  const [aiModel, setAiModel] = useState<string>(() => { try { return localStorage.getItem('social-ai-model') || 'auto'; } catch { return 'auto'; } });
  const [aiModels, setAiModels] = useState<AiModelOption[]>([]);
  const chooseAiModel = (id: string) => { setAiModel(id); try { localStorage.setItem('social-ai-model', id); } catch { /* private window */ } };
  useEffect(() => {
    apiFetch('/api/social-ai/models').then(r => r.ok ? r.json() : null).then(result => {
      if (!result?.options) return;
      setAiModels(result.options);
      setAiModel(current => result.options.some((o: AiModelOption) => o.id === current && o.available) ? current : 'auto');
    }).catch(() => { /* keep Auto */ });
  }, []);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const activeAccounts = data.accounts.filter(a => a.active);
  const dirty = saved !== JSON.stringify(draft) || !!stagedVideo;
  const currentAsset = data.assets.find(a => a.id === draft.asset_id);
  const pendingCount = data.deliveries.filter(d => d.status === 'queued' || d.status === 'processing').length;
  const ready = data.setup.database && !loading;
  const platformLabel = (platform: string) => SOCIAL_PLATFORMS.find(p => p.id === platform)?.label || platform;
  const selectedPlatforms = [...new Set(activeAccounts.filter(a => draft.account_ids.includes(a.id)).map(a => a.platform))];

  useEffect(() => {
    if (view !== 'accounts' || !ready) return;
    let current = true;
    socialRequest<MetaSetupStatus>('/accounts/meta/settings').then(settings => {
      if (current) setSavedMeta(settings);
    }).catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [view, ready]);

  async function refresh(silent = false) {
    try { const next = await loadSocialWorkspace(); setData(next); }
    catch (e) { if (!silent) setError(e instanceof Error ? e.message : 'Could not load workspace.'); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(true); }, 30000);
    setVoiceSupported(!!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition));
    return () => { clearInterval(timer); recognition.current?.abort(); };
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const social = params.get('social');
    if (!social) return;
    setView('accounts');
    if (social === 'youtube_connected') setNotice('YouTube channel connected. Choose it when creating a post.');
    else if (social === 'linkedin_connected') setNotice('LinkedIn profile connected. Choose it when creating a post. Reconnect after about 60 days when LinkedIn access expires.');
    else if (social === 'linkedin_error') setError((params.get('message') || 'Could not connect LinkedIn. Try again.').slice(0, 400));
    else if (social === 'meta_choose' && params.get('session')) {
      const id = params.get('session')!;
      void action('Loading Meta accounts', async () => {
        const result = await socialRequest<Omit<MetaConnectionChoices, 'id'>>(`/accounts/meta/sessions/${encodeURIComponent(id)}`);
        setMetaChoices({ ...result, id }); setMetaSelected(result.reconnect ? result.accounts.map(a => a.external_id) : []);
      });
    } else if (social === 'meta_error') setError((params.get('message') || 'Could not connect Meta. Try again.').slice(0, 400));
    else setError('Could not connect YouTube. Try again.');
    params.delete('session'); params.delete('message');
    params.delete('social');
    window.history.replaceState(null, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [dirty]);
  useEffect(() => { setPreviewUrl(''); }, [draft.asset_id]);
  async function action(label: string, task: () => Promise<void>) {
    setBusy(label); setError(''); setNotice('');
    try { await task(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); }
    finally { setBusy(''); }
  }
  const update = (patch: Partial<SocialDraft>) => { pendingSubmission.current = undefined; setDraft(d => ({ ...d, ...patch })); setPlan(null); };
  const chooseAccounts = (id: string) => update({ account_ids: draft.account_ids.includes(id) ? draft.account_ids.filter(a => a !== id) : [...draft.account_ids, id] });
  function openDraft(post?: SocialPost, duplicate = false) {
    if (dirty && !window.confirm('Discard the unsaved changes in your current draft?')) return;
    const next = post ? { title: duplicate ? `${post.title} (copy)` : post.title, caption: post.caption, transcript: post.transcript, folder_id: post.folder_id, asset_id: post.asset_id,
      youtube_made_for_kids: post.youtube_made_for_kids ?? null, youtube_tags: post.youtube_tags ?? null, account_ids: post.account_ids.filter(id => activeAccounts.some(a => a.id === id)), scheduled_at: duplicate ? null : post.scheduled_at } : emptySocialDraft();
    pendingSubmission.current = undefined; setDraft(next); setDraftId(duplicate ? undefined : post?.id); setSaved(JSON.stringify(next)); setPlan(null); setStagedVideo(null); setTurns([]); setInstruction(''); setReview(false); setView('compose');
  }
  async function saveDraft() {
    let working = { ...draft };
    if (stagedVideo) {
      const asset = await uploadSocialVideo(stagedVideo, draft.folder_id, setProgress);
      working.asset_id = asset.id; setDraft(working); setStagedVideo(null);
      setData(d => ({ ...d, assets: [asset, ...d.assets.filter(a => a.id !== asset.id)] }));
    }
    const post = await saveSocialPost(working, draftId);
    setDraftId(post.id); setSaved(JSON.stringify(working)); await refresh(); return post;
  }
  async function upload(files: FileList | null, folderId: string | null, attach: boolean) {
    if (!files?.length) return;
    const all = Array.from(files);
    const selected = all.filter(f => /\.mp4$/i.test(f.name)), texts = all.filter(f => /\.(txt|srt|vtt|md)$/i.test(f.name));
    if (!selected.length || all.length !== selected.length + texts.length || selected.some(f => f.size <= 0 || f.size > SOCIAL_MAX_VIDEO_BYTES || f.type && f.type !== 'video/mp4')) { setError('Choose MP4 videos up to 2 GB each. You can add a TXT, SRT, VTT or MD transcript with the same file name (or one transcript for one video).'); return; }
    if (texts.some(f => f.size > 240000)) { setError('Each transcript file must be up to 240 KB.'); return; }
    const base = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase();
    await action('Uploading video', async () => {
      let withTranscript = 0;
      for (const file of selected) {
        setProgress(0);
        let asset = await uploadSocialVideo(file, folderId, setProgress);
        const match = texts.find(t => base(t.name) === base(file.name)) || (selected.length === 1 && texts.length === 1 ? texts[0] : undefined);
        if (match) {
          try { asset = await socialRequest<SocialAsset>(`/assets/${asset.id}/transcript`, 'PUT', { name: match.name, text: await match.text() }); withTranscript++; }
          catch (e) { setError(`Video uploaded, but its transcript was not saved: ${e instanceof Error ? e.message : 'try again from Edit.'}`); }
        }
        setData(d => ({ ...d, assets: [asset, ...d.assets.filter(a => a.id !== asset.id)] }));
        if (attach) update({ asset_id: asset.id, ...(!draft.title ? { title: file.name.replace(/\.mp4$/i, '') } : {}) });
      }
      setNotice(`${selected.length} video${selected.length > 1 ? 's' : ''} added to the library${withTranscript ? `, ${withTranscript} with transcript` : ''}.${texts.length && !withTranscript ? ' No transcript matched a video name; add it from Edit.' : ''}`);
    });
  }
  async function readTranscript(file?: File) {
    if (!file) return;
    if (!/\.(txt|srt|vtt|md)$/i.test(file.name) || file.size > 240000) { setError('Choose a TXT, SRT, VTT or MD file up to 240 KB.'); return; }
    await action('Reading transcript', async () => {
      const value = await file.text();
      if (value.length > 60000) throw new Error('Transcript must be up to 60,000 characters.');
      update({ transcript: value });
    });
  }
  async function commandFiles(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files), videos = list.filter(f => /\.mp4$/i.test(f.name)), texts = list.filter(f => /\.(txt|srt|vtt|md)$/i.test(f.name));
    if (videos.length > 1 || list.length !== videos.length + texts.length || videos.some(f => f.size <= 0 || f.size > SOCIAL_MAX_VIDEO_BYTES) || texts.some(f => f.size > 240000)) { setError('Attach one MP4 up to 2 GB and source text files up to 240 KB each.'); return; }
    await action('Attaching files', async () => {
      const source = texts.length ? (await Promise.all(texts.map(f => f.text()))).join('\n\n') : draft.transcript;
      if (source.length > 60000) throw new Error('Combined source text must be up to 60,000 characters.');
      update({ transcript: source });
      if (videos[0]) { setStagedVideo(videos[0]); update({ asset_id: null, title: draft.title || videos[0].name.replace(/\.mp4$/i, '') }); }
      setTurns(t => [...t, { role: 'assistant', text: draft.caption ? 'File attached. What would you like to do with it?' : 'File attached. Should AI write the caption, or will you upload or paste it?' }]);
    });
  }
  async function sendCommand(requestOverride?: string) {
    const request = (requestOverride ?? instruction).trim();
    if (!request || busy || voice) return;
    setTurns(t => [...t, { role: 'user', text: request }]); setInstruction(''); setPlan(null); pendingSubmission.current = undefined;
    await action('Working on your command', async () => {
      let working = { ...draft };
      if (stagedVideo && ready) {
        const asset = await uploadSocialVideo(stagedVideo, draft.folder_id, setProgress);
        working.asset_id = asset.id; setStagedVideo(null);
        setData(d => ({ ...d, assets: [asset, ...d.assets.filter(a => a.id !== asset.id)] }));
        setDraft(working);
      }
      try {
        const response = await socialRequest<Plan>('/plan', 'POST', { request, ai_model: aiModel, draft: working, timezone, history: turns.slice(-8), attachedVideo: stagedVideo ? { name: stagedVideo.name, size: stagedVideo.size } : null });
        setPlan(response);
        if (response.action !== 'status' && response.action !== 'connect') setDraft({ ...working, title: response.title, caption: response.caption, youtube_tags: response.youtube_tags === undefined ? working.youtube_tags : response.youtube_tags, youtube_made_for_kids: response.youtube_made_for_kids ?? working.youtube_made_for_kids, account_ids: response.account_ids, scheduled_at: response.scheduled_at, variants: response.variants !== undefined ? response.variants : working.variants });
        setTurns(t => [...t, { role: 'assistant', text: [response.reply, ...(response.blockers || [])].filter(Boolean).join('\n\n') }]);
        if (response.action === 'connect') { setView('accounts'); connectPlatform(response.connect_platform || 'telegram'); }
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Command failed. Please try again.';
        setTurns(t => [...t, { role: 'assistant', text: message }]); throw e;
      }
    });
  }
  // AI writes a unique title / description / tags for each selected account.
  async function generateVariants() {
    if (busy || !draft.account_ids.length) return;
    await action(`AI is writing a version for ${draft.account_ids.length} account${draft.account_ids.length === 1 ? '' : 's'}`, async () => {
      const result = await socialRequest<{ variants: Record<string, SocialVariant>; written: number; requested: number }>('/variants', 'POST', { draft, ai_model: aiModel, request:'Write a unique SEO title, description and tags for each account.' });
      pendingSubmission.current = undefined;
      setDraft(d => ({ ...d, variants: { ...(d.variants || {}), ...result.variants } }));
      const text = `AI wrote a separate title, description and tags for ${result.written} of ${result.requested} accounts.${result.written < result.requested ? ' The remaining accounts will use the main content; you can try again.' : ''} You can review or edit each account's version in the Post editor.`;
      setNotice(text); setTurns(t => [...t, { role: 'assistant', text }]);
    });
  }
  async function connectYoutube() {
    await action('Opening Google sign-in', async () => {
      const { url } = await socialRequest<{ url: string }>('/accounts/youtube/start');
      window.location.href = url;
    });
  }
  async function connectLinkedIn() {
    await action('Opening LinkedIn sign-in', async () => {
      const { url } = await socialRequest<{ url: string }>('/accounts/linkedin/start');
      window.location.href = url;
    });
  }
  // One entry point for Add account, Reconnect and AI "connect" actions.
  function connectPlatform(platform: SocialPlatform, account?: SocialAccount) {
    setError('');
    if (platform === 'youtube') void connectYoutube();
    else if (platform === 'linkedin') void connectLinkedIn();
    else if (platform === 'facebook' || platform === 'instagram') void connectMeta(platform, account?.id);
    else if (platform === 'discord') setDiscordForm({ name: account?.name || '', webhook: '' });
    else { setAccountForm({ name: account?.name || '', token: '', channel: account?.external_id || '' }); setShowConnect(true); }
  }
  async function openMetaSetup() {
    await action('Loading Meta setup', async () => {
      const settings = await socialRequest<MetaSetupStatus>('/accounts/meta/settings');
      setPendingMetaPlatform(null); setReconnectId(null); setMetaSetup(settings);
    });
  }
  async function connectMeta(platform: 'facebook' | 'instagram', accountId?: string) {
    setReconnectId(accountId || null);
    await action('Opening Meta sign-in', async () => {
      const settings = await socialRequest<MetaSetupStatus>('/accounts/meta/settings');
      // Without a saved Meta app, the simplest path is a Page access token; app setup stays available on the Accounts card.
      if (!settings.ready) { setMetaTokenForm({ token: '', facebook: true, instagram: true }); return; }
      const { url } = await socialRequest<{ url: string }>(`/accounts/meta/start?platform=${platform}${accountId ? `&reconnect_id=${encodeURIComponent(accountId)}` : ''}`);
      window.location.href = url;
    });
  }
  function startVoice() {
    if (voice) { recognition.current?.stop(); return; }
    const Speech = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Speech) return;
    const rec = new Speech(); rec.lang = 'hi-IN'; rec.interimResults = false; rec.continuous = false;
    rec.onresult = (event: any) => setInstruction(v => `${v} ${event.results[0][0].transcript}`.trim().slice(0, 3000));
    rec.onerror = () => { setVoice(false); setError('Voice input unavailable. Allow microphone access or type your instruction.'); };
    rec.onend = () => setVoice(false);
    recognition.current = rec;
    try { rec.start(); setVoice(true); } catch { setError('Could not start voice input. Type your instruction instead.'); }
  }
  const submitting = useRef(false);
  const pendingSubmission = useRef<string | undefined>(undefined);
  async function approvePlan() {
    if (busy || submitting.current) return;
    submitting.current = true;
    await action('Scheduling post', async () => {
      try {
        if (!data.setup.scheduler) throw new Error('Scheduler offline. Refresh before approving.');
        validateSocialPublish(draft, data.accounts, Date.now(), { assetSize: currentAsset?.size, telegramMaxBytes: data.setup.telegramMaxBytes });
        const postId = pendingSubmission.current || (await saveDraft()).id;
        pendingSubmission.current = postId;
        await socialRequest(`/posts/${postId}/submit`, 'POST');
        setTurns(t => [...t, { role: 'assistant', text: `Schedule saved: ${accountNames(draft.account_ids)} - ${when(draft.scheduled_at)} (${timezone}).`, postId }]);
        setReview(false); const next = emptySocialDraft(); setDraft(next); setDraftId(undefined);
        setSaved(JSON.stringify(next)); setPlan(null); pendingSubmission.current = undefined;
        setNotice('Schedule saved. Delivery status appears in the chat.'); await refresh();
      } catch (e) {
        setTurns(t => [...t, { role: 'assistant', text: e instanceof Error ? e.message : 'Scheduling failed. Please retry.' }]);
        throw e;
      }
    });
    submitting.current = false;
  }
  function requestReview() {
    setError('');
    if (stagedVideo) { setError('Send your command or save the draft first to upload the attached video.'); return; }
    try { validateSocialPublish(draft, data.accounts, Date.now(), { assetSize: currentAsset?.size, telegramMaxBytes: data.setup.telegramMaxBytes }); setReview(true); }
    catch (e) { setError(e instanceof Error ? e.message : 'Check this draft.'); }
  }
  const accountNames = (ids: string[]) => ids.map(id => data.accounts.find(a => a.id === id)?.name || 'Unavailable account').join(', ');
  const tabs: { id: View; label: string; icon: typeof Share2; hint: string; count?: number }[] = [
    { id: 'command', label: 'AI Command Center', icon: Sparkles, hint: 'Tell AI what to post, where and when. It prepares captions, channels and time for your approval.' },
    { id: 'compose', label: 'Post editor', icon: Share2, hint: 'Write or fine-tune a post, choose channels, give each account its own version and schedule it.' },
    { id: 'library', label: 'Media & folders', icon: FolderOpen, hint: 'Upload videos (up to 2 GB), organise them in folders and reuse saved drafts.', count: data.assets.filter(a => a.status === 'ready').length },
    { id: 'queue', label: 'Schedule & activity', icon: CalendarClock, hint: 'Every destination’s status: queued, sending, published or needs attention.', count: pendingCount },
    { id: 'accounts', label: 'Accounts', icon: Link2, hint: 'Connect channels and pages, video storage and app setup.', count: activeAccounts.length },
  ];
  const current = tabs.find(t => t.id === view)!;
  const stats: [string, number, string][] = [['Channels', activeAccounts.length, 'accounts'], ['Videos', data.assets.filter(a => a.status === 'ready').length, 'library'], ['Queued', pendingCount, 'queue'], ['Published', data.deliveries.filter(d => d.status === 'published').length, 'queue']];
  const attention = data.deliveries.filter(d => d.status === 'failed' || d.status === 'uncertain').length;

  return <main className="max-w-[1480px] mx-auto px-4 sm:px-6 lg:px-8 py-5 lg:py-7 text-ink">
    <div className="grid lg:grid-cols-[236px_minmax(0,1fr)] gap-5 lg:gap-7 items-start">
      {/* Workspace navigation: a sidebar on desktop, a scrollable tab row on small screens */}
      <aside className="lg:sticky lg:top-20 space-y-4 min-w-0">
        <div className="hidden lg:flex items-center gap-2.5 px-1">
          <span className="w-9 h-9 rounded-xl bg-fuchsia-400/10 border border-fuchsia-400/25 text-fuchsia-300 flex items-center justify-center"><Share2 className="w-4 h-4" /></span>
          <div className="min-w-0"><p className="font-display font-bold leading-tight">Social Manager</p><p className="text-[11px] text-ink-3">AI publishing workspace</p></div>
        </div>
        <nav aria-label="Social workspace" className="flex lg:flex-col gap-1 overflow-x-auto [scrollbar-width:none] -mx-1 px-1 lg:mx-0 lg:px-0">
          {tabs.map(({ id, label, icon: Icon, count }) => (
            <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}
              className={`shrink-0 flex items-center gap-2.5 h-10 px-3 rounded-lg text-[13px] font-semibold transition-colors whitespace-nowrap ${view === id ? 'bg-accent/12 text-ink ring-1 ring-accent/35' : 'text-ink-2 hover:bg-surface-2 hover:text-ink'}`}>
              <Icon className={`w-4 h-4 ${view === id ? 'text-accent' : ''}`} />
              <span className="lg:flex-1 text-left">{label}</span>
              {!!count && <span className={`min-w-5 h-5 px-1.5 rounded-full text-[10.5px] font-bold flex items-center justify-center ${id === 'queue' ? 'bg-accent text-on-accent' : 'bg-surface-3 text-ink-2'}`}>{count}</span>}
            </button>
          ))}
        </nav>
        <div className="hidden lg:block card p-4 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {stats.map(([label, value, target]) => <button key={label} onClick={() => setView(target as View)} className="rounded-lg bg-surface-2 border border-line p-2.5 text-left hover:border-line-strong"><p className="text-lg font-bold leading-none">{value}</p><p className="text-[11px] text-ink-3 mt-1">{label}</p></button>)}
          </div>
          <div className="space-y-1.5 text-xs pt-1">
            <p className="flex items-center gap-2"><span className={`dot ${data.setup.scheduler ? 'text-success' : 'text-warning'}`} />{data.setup.scheduler ? 'Scheduler online' : 'Scheduler offline'}</p>
            <p className="flex items-center gap-2"><span className={`dot ${data.setup.database ? 'text-success' : 'text-warning'}`} />{data.setup.database ? 'Workspace ready' : 'Setup needed'}</p>
            {attention > 0 && <button onClick={() => { setQueueFilter('failed'); setView('queue'); }} className="flex items-center gap-2 text-danger hover:underline"><AlertCircle className="w-3.5 h-3.5" />{attention} need{attention === 1 ? 's' : ''} attention</button>}
          </div>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="flex flex-wrap gap-3 items-start justify-between mb-5">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold font-display flex items-center gap-2.5"><current.icon className="w-6 h-6 text-accent" />{current.label}</h1>
            <p className="text-ink-3 text-sm mt-1 max-w-2xl">{current.hint}</p>
          </div>
          <div className="flex gap-2 items-center">
            <span className={`badge lg:hidden ${data.setup.scheduler ? 'badge-success' : 'badge-warning'}`}><span className="dot" />{data.setup.scheduler ? 'Scheduler online' : 'Scheduler offline'}</span>
            {view !== 'compose' && <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => { setPlan(null); setView('compose'); }}><Plus className="w-4 h-4" />New post</button>}
            <button className="btn btn-ghost btn-sm" disabled={!!busy || loading} onClick={() => action('Refreshing', () => refresh())} title="Refresh workspace"><RefreshCw className="w-4 h-4" />Refresh</button>
          </div>
        </header>
    {loading && <p className="text-sm text-ink-3 mb-4" role="status">Loading your workspace…</p>}
    {!loading && (!data.setup.database || !data.setup.encryption || !data.setup.scheduler) && <div className="panel p-4 mb-5 border-warning/30 bg-warning/5 text-sm" role="status">
      <p className="font-semibold text-warning mb-1">{!data.setup.database ? 'Workspace setup needed' : !data.setup.encryption ? 'Account encryption setup needed' : 'Start the scheduler to publish'}</p>
      <p className="text-ink-2">{data.setup.message || (!data.setup.encryption ? 'An administrator needs to configure secure account-token storage.' : 'You can prepare and save drafts. Scheduled posts require a running background worker.')}</p>
      <p className="text-ink-3 text-xs mt-2">Setup instructions: SOCIAL_MEDIA_MANAGER.md in the project. Telegram, YouTube, Facebook Pages and Instagram Reels are supported. Meta app setup is required for Facebook/Instagram.</p>
    </div>}
    {error && <div role="alert" className="panel border-danger/40 bg-danger/5 text-danger p-3 mb-4 flex gap-2 items-start"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /><span className="flex-1 text-sm">{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}><X className="w-4 h-4" /></button></div>}
    {notice && <div role="status" className="panel border-success/30 bg-success/5 p-3 mb-4 flex gap-2 items-start text-sm"><CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-success" /><span className="flex-1 text-ink-2">{notice}</span><button aria-label="Dismiss message" className="text-ink-3 hover:text-ink" onClick={() => setNotice('')}><X className="w-4 h-4" /></button></div>}

    {view === 'command' && <SocialCommandCenter aiModel={aiModel} aiModels={aiModels} onAiModel={chooseAiModel} data={data} draft={draft} busy={busy} progress={progress} instruction={instruction} onInstruction={setInstruction} turns={turns} onSend={() => void sendCommand()} onFiles={files => void commandFiles(files)} onReview={() => void approvePlan()} onSchedule={scheduled_at => { pendingSubmission.current = undefined; setDraft(d => ({ ...d, scheduled_at })); }} onGenerateTags={() => void sendCommand('Generate relevant YouTube keyword tags from the current title, transcript and caption. Keep the caption, audience, channels and schedule unchanged.')} onTags={youtube_tags => { pendingSubmission.current = undefined; setDraft(d => ({ ...d, youtube_tags })); }} onAudience={youtube_made_for_kids => { pendingSubmission.current = undefined; setDraft(d => ({ ...d, youtube_made_for_kids })); }} onVariants={variants => { pendingSubmission.current = undefined; setDraft(d => ({ ...d, variants })); }} onGenerateVariants={() => void generateVariants()} onThumbnail={thumbnail_id => { pendingSubmission.current = undefined; setDraft(d => ({ ...d, thumbnail_id })); }} onSave={() => action('Saving draft', async () => { await saveDraft(); setNotice('Draft saved.'); })} onAccounts={() => setView('accounts')} onEditor={() => setView('compose')} onQueue={() => setView('queue')} onRemoveVideo={() => { setStagedVideo(null); update({ asset_id: null }); }} onVoice={startVoice} voice={voice} voiceSupported={voiceSupported} plan={plan} stagedVideoName={stagedVideo?.name} />}

    {view === 'compose' && <div className="grid xl:grid-cols-[minmax(0,1fr)_350px] gap-5">
      <section className="card p-5 sm:p-6 space-y-5">
        <div className="flex justify-between items-center gap-3"><div><h2 className="text-lg font-semibold">Create a post</h2><p className="text-xs text-ink-3 mt-1">{draftId ? dirty ? 'Unsaved changes' : 'Draft saved' : 'New draft · save before leaving'}</p></div><button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => openDraft()}><Plus className="w-4 h-4" />New draft</button></div>
        <fieldset disabled={!!busy} className="space-y-5 min-w-0">
          <label className="block"><span className="field-label">Internal title</span><input className="input" placeholder="e.g. Daily current affairs · Episode 01" maxLength={200} value={draft.title} onChange={e => update({ title: e.target.value })} />{selectedPlatforms.includes('youtube') && <span className={`text-xs block mt-1 ${draft.title.length > 100 ? 'text-danger' : 'text-ink-3'}`}>{draft.title.length} / 100 characters · used as the YouTube video title</span>}</label>
          <label className="block"><span className="field-label">Folder</span><select className="select" value={draft.folder_id || ''} onChange={e => {
            const folder = data.folders.find(f => f.id === e.target.value);
            update({ folder_id: folder?.id || null, ...(folder ? { account_ids: folder.account_ids.filter(id => activeAccounts.some(a => a.id === id)) } : {}) });
          }}><option value="">Unfiled</option>{data.folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select><span className="text-xs text-ink-3 mt-1 block">Choosing a folder applies its default channels. Review them before publishing.</span></label>
          <div className="panel p-4 border-dashed">
            <div className="flex flex-wrap justify-between gap-3 items-center"><div className="flex gap-3 items-center min-w-0">{currentAsset ? <VideoThumbnail key={currentAsset.id} assetId={currentAsset.id} className="w-32 shrink-0" /> : <Video className="w-6 h-6 text-accent" />}<div className="min-w-0"><p className="font-medium text-sm truncate">{currentAsset?.name || 'Add a video'}</p><p className="text-xs text-ink-3">{currentAsset ? sizeLabel(currentAsset.size) : 'MP4 · up to 2 GB'}</p></div></div>
              <label className={`btn btn-secondary btn-sm cursor-pointer ${!ready ? 'opacity-50' : ''}`}><Upload className="w-4 h-4" />{currentAsset ? 'Replace video' : 'Upload video'}<input type="file" className="sr-only" accept="video/mp4,.mp4" disabled={!ready || !!busy} onChange={e => { void upload(e.target.files, draft.folder_id, true); e.target.value = ''; }} /></label></div>
            <select aria-label="Choose a video from library" className="select mt-3" value={draft.asset_id || ''} onChange={e => update({ asset_id: e.target.value || null })}><option value="">Text post · no video</option>{data.assets.filter(a => a.status === 'ready').map(a => <option key={a.id} value={a.id}>{a.name} · {sizeLabel(a.size)}</option>)}</select>
            {(currentAsset || stagedVideo) && <div className="mt-4 pt-4 border-t border-line"><p className="field-label">Custom thumbnail</p><ThumbnailPicker thumbnailId={draft.thumbnail_id} assetId={currentAsset?.id || null} busy={!!busy} onChange={thumbnail_id => update({ thumbnail_id })} /></div>}
            {busy === 'Uploading video' && <p className="text-xs text-accent mt-2" role="status">Uploading… {progress}%{progress === 100 ? ' · verifying storage' : ''}</p>}
            {currentAsset && <button className="text-xs text-accent mt-3" onClick={() => action('Loading preview', async () => { const result = await socialRequest<{ url: string }>(`/assets/${currentAsset.id}/preview`); setPreviewUrl(result.url); })}>Preview video</button>}
            {previewUrl && <video controls className="mt-3 w-full max-h-72 rounded-lg bg-black" src={previewUrl} onError={() => { setPreviewUrl(''); setError('Video preview could not play. Try another MP4 or upload it again.'); }} />}
          </div>
          <div><div className="flex justify-between gap-2 items-center mb-1"><label className="field-label" htmlFor="social-transcript">Transcript / source text</label><label className="text-xs text-accent cursor-pointer">Import TXT / SRT / VTT<input type="file" className="sr-only" accept=".txt,.srt,.vtt" disabled={!!busy} onChange={e => { void readTranscript(e.target.files?.[0]); e.target.value = ''; }} /></label></div><textarea id="social-transcript" className="textarea min-h-32" placeholder="Paste what was said in the video. AI can use this to prepare the caption." maxLength={60000} value={draft.transcript} onChange={e => update({ transcript: e.target.value })} /><p className="text-xs text-ink-3 mt-1">Source text stays with the draft; only the caption below is published. Automatic transcription is planned.</p></div>
          <label className="block"><span className="field-label">Public caption</span><textarea className="textarea min-h-36" placeholder="Write a caption, or ask AI to prepare one from the transcript…" maxLength={4096} value={draft.caption} onChange={e => update({ caption: e.target.value })} /><span className={`text-xs block mt-1 ${draft.caption.length > socialCaptionLimit(selectedPlatforms, !!draft.asset_id) ? 'text-danger' : 'text-ink-3'}`}>{draft.caption.length.toLocaleString()} / {socialCaptionLimit(selectedPlatforms, !!draft.asset_id).toLocaleString()} characters{selectedPlatforms.length ? ` · used as the ${selectedPlatforms.includes('youtube') ? 'YouTube description' : ''}${selectedPlatforms.includes('youtube') && selectedPlatforms.includes('telegram') ? ' and ' : ''}${selectedPlatforms.includes('telegram') ? `Telegram ${draft.asset_id ? 'video' : 'text'} caption` : ''}` : ''}</span></label>
          {selectedPlatforms.includes('youtube') && <YouTubeTags value={draft.youtube_tags} disabled={!!busy} onChange={youtube_tags => update({ youtube_tags })} onGenerate={() => void sendCommand('Generate relevant YouTube keyword tags from the current title, transcript and caption. Keep the caption, audience, channels and schedule unchanged.')} />}
          {selectedPlatforms.includes('youtube') && <YouTubeAudience value={draft.youtube_made_for_kids} disabled={!!busy} onChange={youtube_made_for_kids => update({ youtube_made_for_kids })} />}
        </fieldset>
      </section>
      <aside className="space-y-5">
        <section className="card p-5"><h2 className="font-semibold flex items-center gap-2"><Link2 className="w-4 h-4 text-accent" />Publish to</h2><p className="text-xs text-ink-3 mt-1 mb-4">Select each destination account.</p>
          {!activeAccounts.length ? <div className="panel p-4 text-sm text-ink-3">Connect your first channel to start.<button onClick={() => setView('accounts')} className="text-accent flex gap-1 items-center mt-3">Connect accounts <ChevronRight className="w-3 h-3" /></button></div> : <ChannelPicker accounts={activeAccounts} folders={data.folders} selected={draft.account_ids} disabled={!!busy} onChange={account_ids => update({ account_ids })} />}
          {draft.account_ids.length > 0 && <div className="mt-4"><SocialVariantsEditor draft={draft} accounts={activeAccounts} busy={!!busy} onChange={variants => update({ variants })} onGenerate={() => void generateVariants()} /></div>}
          <div className="flex flex-wrap gap-1.5 mt-4">{SOCIAL_PLATFORMS.filter(p => !p.available).map(p => <span key={p.id} className="badge badge-neutral" title={p.note}>{p.label} · planned</span>)}</div>
        </section>
        <section className="card p-5 space-y-3"><h2 className="font-semibold flex gap-2 items-center"><CalendarClock className="w-4 h-4 text-accent" />When to publish</h2>
          <label className="block text-xs text-ink-3">Date & time · {timezone}<input type="datetime-local" className="input mt-2" disabled={!!busy} min={inputTime(new Date(Date.now() + 60000).toISOString())} value={inputTime(draft.scheduled_at)} onChange={e => { const d = new Date(e.target.value); update({ scheduled_at: e.target.value && Number.isFinite(d.getTime()) ? d.toISOString() : null }); }} /></label>
          {draft.scheduled_at && <button className="text-xs text-accent" disabled={!!busy} onClick={() => update({ scheduled_at: null })}>Clear · publish on next worker run</button>}
          <p className="text-xs text-ink-3">{draft.scheduled_at ? when(draft.scheduled_at) : 'No time selected: queue for the next worker run.'} Posts are processed in order; large queues may publish later.</p>
          <button className="btn btn-secondary w-full" disabled={!ready || !!busy} onClick={() => action('Saving draft', async () => { await saveDraft(); setNotice('Draft saved.'); })}><Save className="w-4 h-4" />Save draft</button>
          <button className="btn btn-primary w-full" disabled={!ready || !!busy || !data.setup.scheduler || !data.setup.encryption} onClick={requestReview}><Send className="w-4 h-4" />Review & {draft.scheduled_at ? 'schedule' : 'queue post'}</button>
        </section>
        <section className="card p-5"><h2 className="font-semibold mb-2">Need AI to handle this?</h2><p className="text-xs text-ink-3 mb-3">Your current video, transcript and post details stay attached when you switch to the Command Center.</p><button className="btn btn-secondary btn-sm w-full" onClick={() => setView('command')}><Sparkles className="w-4 h-4" />Open AI Command Center</button></section>
      </aside>
    </div>}

    {view === 'library' && <div className={`grid gap-5 ${showFolders ? 'lg:grid-cols-[260px_minmax(0,1fr)]' : ''}`}>
      {showFolders && <aside className="card p-5 space-y-3"><div className="flex items-center justify-between gap-2"><h2 className="font-semibold">Folders</h2><button type="button" className="btn btn-ghost btn-xs" onClick={() => setShowFolders(false)} title="Hide folders" aria-expanded="true"><PanelLeftClose />Hide</button></div><button className={`w-full text-left rounded-lg p-2 text-sm ${libraryFolder === 'all' ? 'bg-accent/10 text-accent' : ''}`} onClick={() => setLibraryFolder('all')}>All media</button><button className={`w-full text-left rounded-lg p-2 text-sm ${libraryFolder === 'unfiled' ? 'bg-accent/10 text-accent' : ''}`} onClick={() => setLibraryFolder('unfiled')}>Unfiled</button>
        {data.folders.map(f => <button className={`w-full flex items-center gap-2 text-left rounded-lg p-2 text-sm ${libraryFolder === f.id ? 'bg-accent/10 text-accent' : ''}`} key={f.id} onClick={() => setLibraryFolder(f.id)}><FolderOpen className="w-4 h-4 shrink-0" /><span className="truncate">{f.name}</span></button>)}
        <form className="pt-3 border-t border-line space-y-2" onSubmit={e => { e.preventDefault(); void action('Creating folder', async () => { const f = await socialRequest('/folders', 'POST', { name: folderName, account_ids: [] }); setFolderName(''); await refresh(); setLibraryFolder(f.id); }); }}><input aria-label="New folder name" className="input" maxLength={100} placeholder="New folder name" value={folderName} disabled={!!busy} onChange={e => setFolderName(e.target.value)} /><button className="btn btn-secondary btn-sm w-full" disabled={!ready || !!busy || !folderName.trim()}><FolderPlus className="w-4 h-4" />Create folder</button></form>
      </aside>}
      <section className="space-y-5 min-w-0">
        {!showFolders && <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowFolders(true)} aria-expanded="false"><PanelLeftOpen />Show folders</button>
          <span className="text-sm text-ink-3 flex items-center gap-1.5"><FolderOpen className="w-4 h-4" />{libraryFolder === 'all' ? 'All media' : libraryFolder === 'unfiled' ? 'Unfiled' : data.folders.find(f => f.id === libraryFolder)?.name || 'All media'}</span>
        </div>}
        {data.folders.filter(f => f.id === libraryFolder).map(f => {
          const chosen = activeAccounts.filter(a => f.account_ids.includes(a.id));
          return <div key={f.id} className="card">
            <button type="button" className="w-full flex flex-wrap items-center gap-3 p-4 text-left" aria-expanded={showDefaults} onClick={() => setShowDefaults(v => !v)}>
              <span className="min-w-0 flex-1"><span className="block font-semibold">Default channels · {f.name}</span><span className="block text-xs text-ink-3 mt-0.5">{chosen.length} of {activeAccounts.length} channels selected · used when this folder is chosen in a draft</span></span>
              {!showDefaults && chosen.length > 0 && <span className="flex items-center -space-x-1">{chosen.slice(0, 8).map(a => <span key={a.id} className="rounded-full ring-2 ring-surface" title={a.name}><PlatformIcon platform={a.platform} size={20} /></span>)}{chosen.length > 8 && <span className="ml-2 text-xs text-ink-3">+{chosen.length - 8}</span>}</span>}
              <span className="btn btn-ghost btn-xs">{showDefaults ? 'Hide' : 'Show'}<ChevronDown className={`transition-transform ${showDefaults ? 'rotate-180' : ''}`} /></span>
            </button>
            {showDefaults && <div className="px-4 pb-4 border-t border-line pt-3">
              <p className="text-xs text-ink-3 mb-3">Uploading a file never publishes it automatically.</p>
              <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-1.5">{activeAccounts.length ? activeAccounts.map(a => <label key={a.id} className={`flex gap-2.5 items-center text-sm rounded-lg border px-2.5 py-2 cursor-pointer ${f.account_ids.includes(a.id) ? 'border-accent/40 bg-accent/5' : 'border-line hover:border-line-strong'}`}><input type="checkbox" checked={f.account_ids.includes(a.id)} disabled={!!busy} onChange={() => action('Saving folder channels', async () => { await socialRequest(`/folders/${f.id}`, 'PUT', { account_ids: f.account_ids.includes(a.id) ? f.account_ids.filter(id => id !== a.id) : [...f.account_ids, a.id] }); await refresh(); })} /><PlatformIcon platform={a.platform} size={18} /><span className="truncate">{a.name}</span></label>) : <p className="text-sm text-ink-3">Connect a channel from Accounts first.</p>}</div>
            </div>}
          </div>;
        })}
        <div className="card p-5"><div className="flex flex-wrap justify-between gap-3 mb-4 items-center"><h2 className="font-semibold">Video library</h2><label className={`btn btn-primary btn-sm cursor-pointer ${!ready || busy ? 'opacity-50' : ''}`}><Upload className="w-4 h-4" />Upload videos<input className="sr-only" type="file" multiple accept="video/mp4,.mp4,.txt,.srt,.vtt,.md" disabled={!ready || !!busy} onChange={e => { void upload(e.target.files, libraryFolder === 'all' || libraryFolder === 'unfiled' ? null : libraryFolder, false); e.target.value = ''; }} /></label></div>
          <p className="text-xs text-ink-3 mb-4">MP4, up to 2 GB each. Select a TXT/SRT/VTT/MD transcript together with the video (same file name) to keep them together; add or edit one later with Edit. Showing the latest 200 uploads. {busy === 'Uploading video' ? `Uploading… ${progress}%` : 'Choose multiple files to upload in sequence.'}</p>
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">{data.assets.filter(a => a.status === 'ready' && (libraryFolder === 'all' || libraryFolder === 'unfiled' ? libraryFolder === 'all' || !a.folder_id : a.folder_id === libraryFolder)).map(a => <div className="panel p-4" key={a.id}><VideoThumbnail assetId={a.id} className="mb-3" /><p className="font-medium text-sm truncate" title={a.name}>{a.name}</p><p className="text-xs text-ink-3 mt-1">{sizeLabel(a.size)} · {data.folders.find(f => f.id === a.folder_id)?.name || 'Unfiled'}</p><p className={`text-xs mt-1 flex items-center gap-1 truncate ${a.transcript_name ? 'text-success' : 'text-ink-3'}`} title={a.transcript_name || 'No transcript attached'}><FileText className="w-3 h-3 shrink-0" />{a.transcript_name ? `Transcript · ${a.transcript_name}` : 'No transcript'}</p><button className="btn btn-secondary btn-sm mt-3 w-full" disabled={!!busy} onClick={() => useAssetInPost(a)}>Use in a post <ChevronRight className="w-3 h-3" /></button>
            <div className="grid grid-cols-2 gap-1.5 mt-1.5">
              <button type="button" className="btn btn-ghost btn-xs" disabled={!!busy} onClick={() => openVideoEditor(a)}><Pencil />Edit</button>
              <button type="button" className="btn btn-danger btn-xs" disabled={!!busy} onClick={() => {
                const drafts = data.posts.filter(p => p.state === 'draft' && p.asset_id === a.id).length;
                if (!window.confirm(`Delete “${a.name}”? It is removed from the library and from storage and cannot be recovered.${drafts ? ` ${drafts} draft${drafts === 1 ? '' : 's'} using it will lose the video.` : ''} Published posts stay on the platforms.`)) return;
                void action('Deleting video', async () => { await socialRequest(`/assets/${a.id}`, 'DELETE'); if (draft.asset_id === a.id) update({ asset_id: null }); await refresh(); setNotice(`Deleted “${a.name}”.`); });
              }}><Trash2 />Delete</button>
            </div></div>)}</div>
          {!data.assets.some(a => a.status === 'ready' && (libraryFolder === 'all' || (libraryFolder === 'unfiled' ? !a.folder_id : a.folder_id === libraryFolder))) && <Empty icon={Video} title="Your next story starts here" text="Upload videos, then pair them with transcripts and connected channels." />}
        </div>
        <div className="card p-5"><h2 className="font-semibold mb-4">Saved drafts</h2>{!data.posts.some(p => p.state === 'draft') && <p className="text-sm text-ink-3">Save a post from Create post to see it here.</p>}<div className="space-y-2">{data.posts.filter(p => p.state === 'draft').map(p => <button className="panel p-3 w-full text-left flex gap-3 items-center justify-between" key={p.id} disabled={!!busy} onClick={() => openDraft(p)}><span><span className="block font-medium text-sm">{p.title || 'Untitled draft'}</span><span className="text-xs text-ink-3">{accountNames(p.account_ids) || 'No channels selected'}</span></span><ChevronRight className="w-4 h-4" /></button>)}</div></div>
      </section>
    </div>}

    {view === 'queue' && <section className="card p-5"><div className="flex flex-wrap gap-3 items-center justify-between mb-5"><div><h2 className="font-semibold">Schedule & publishing activity</h2><p className="text-xs text-ink-3 mt-1">One result per destination · times in {timezone} · latest 500 deliveries · refreshes every 30 seconds</p></div><select className="select max-w-48" aria-label="Filter publishing activity" value={queueFilter} onChange={e => setQueueFilter(e.target.value)}>{['all', 'queued', 'processing', 'published', 'failed', 'uncertain', 'cancelled'].map(s => <option key={s} value={s}>{s === 'all' ? 'All statuses' : s}</option>)}</select></div>
      <div className="space-y-3">{data.deliveries.filter(d => queueFilter === 'all' || d.status === queueFilter).map(d => {
        const post = data.posts.find(p => p.id === d.post_id), account = data.accounts.find(a => a.id === d.account_id);
        return <article className="panel p-4" key={d.id}><div className="flex flex-wrap gap-3 justify-between"><div><div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold text-sm">{post ? contentFor(post, d.account_id).title || post.title : 'Older post'}</h3><span className={`badge ${d.status === 'published' ? 'badge-success' : d.status === 'failed' || d.status === 'uncertain' ? 'badge-danger' : 'badge-neutral'}`}>{d.status}</span></div><p className="text-xs text-ink-3 mt-2 flex items-center gap-1.5 flex-wrap">{account && <PlatformIcon platform={account.platform} size={16} />}{account?.name || 'Unavailable channel'} ·{when(d.published_at || d.scheduled_at)} · {d.attempts} attempt{d.attempts === 1 ? '' : 's'}</p></div><div className="flex flex-wrap gap-2 items-start">{post && d.status === 'queued' && data.deliveries.filter(item => item.post_id === post.id).every(item => item.status === 'queued') && <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => { setError(''); setEditVideo(null); setEditingSchedule({ ...post, scheduled_at: d.scheduled_at }); }}>Edit</button>}{d.status === 'queued' && <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => action('Cancelling delivery', async () => { await socialRequest(`/deliveries/${d.id}/cancel`, 'POST'); await refresh(); })}><X className="w-3 h-3" />Cancel</button>}{d.status === 'failed' && <button className="btn btn-secondary btn-sm" disabled={!!busy || !data.setup.scheduler || !account?.active} onClick={() => { if (!window.confirm(`Retry this rejected post to ${account?.name}?`)) return; void action('Retrying delivery', async () => { await socialRequest(`/deliveries/${d.id}/retry`, 'POST'); await refresh(); }); }}>Retry</button>}{post && <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => openDraft(post, true)}>Copy to draft</button>}{d.published_url && <a className="btn btn-secondary btn-sm" href={d.published_url} target="_blank" rel="noreferrer">View post <ExternalLink className="w-3 h-3" /></a>}</div></div>{d.error && <p className={`text-xs mt-3 ${d.status === 'uncertain' || d.status === 'published' ? 'text-warning' : 'text-danger'}`}>{d.error}</p>}{d.status === 'processing' && <p className="text-xs text-ink-3 mt-3">Sending to the platform. This delivery can no longer be cancelled.</p>}</article>;
      })}</div>
      {!data.deliveries.some(d => queueFilter === 'all' || d.status === queueFilter) && <Empty icon={CalendarClock} title="A clear schedule, ready to fill" text="Review a draft and queue it for your selected channels. Each channel gets its own delivery status." />}
    </section>}

    {view === 'accounts' && <section className="space-y-5">
      {ready && <R2StorageSettings onNotice={setNotice} />}
      <div className="card p-5 flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="font-semibold">Facebook &amp; Instagram setup</h2>
          <p className="text-sm mt-1">{savedMeta?.appId ? <>Saved Meta App ID: <strong>{savedMeta.appId}</strong> ({savedMeta.verifiedAt ? 'Verified' : 'Unverified'})</> : savedMeta ? 'No Meta App ID saved.' : 'Loading Meta setup…'}</p>
        </div><div className="flex flex-wrap gap-2">
          <button className="btn btn-primary" disabled={!!busy || !ready || !data.setup.encryption} onClick={() => { setError(''); setMetaTokenForm({ token: '', facebook: true, instagram: true }); }}>Connect with Page access token</button>
          <button className="btn btn-secondary" disabled={!!busy || !ready || !data.setup.encryption} onClick={() => void openMetaSetup()}>{savedMeta?.appId ? 'Edit Meta app setup' : 'Set up Meta app'}</button>
          {savedMeta?.appId && <button className="btn btn-secondary" disabled={!!busy} onClick={() => {
            if (!window.confirm(`Delete saved Meta setup for App ID ${savedMeta.appId}? This removes the setup ID and secret from this workspace. Existing channel connections are managed separately below.`)) return;
            void action('Deleting Meta setup', async () => {
              setSavedMeta(await socialRequest<MetaSetupStatus>('/accounts/meta/settings', 'DELETE'));
              setNotice('Meta setup deleted. Use Set up Meta app to enter another App ID.');
            });
          }}>Delete saved setup</button>}
        </div>
      </div>
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">{SOCIAL_PLATFORMS.map(p => { const count = activeAccounts.filter(a => a.platform === p.id).length; return <div className="card p-5" key={p.id}><div className="flex items-center justify-between gap-2 mb-4"><h2 className="font-semibold flex items-center gap-2"><PlatformIcon platform={p.id} size={28} />{p.label}</h2><span className={`badge ${count ? 'badge-success' : 'badge-neutral'}`}>{count ? `${count} connected` : p.available ? 'Available' : 'Planned'}</span></div><p className="text-sm text-ink-3 min-h-12">{p.note}</p><button className="btn btn-secondary btn-sm mt-4 w-full" disabled={!p.available || !!busy || (p.id !== 'telegram' && (!ready || !data.setup.encryption))} onClick={() => connectPlatform(p.id)}><Plus className="w-4 h-4" />{p.available ? (count ? 'Add another account' : 'Add account') : 'Coming later'}</button></div>; })}</div>
      <div className="card p-5"><h2 className="font-semibold mb-2">Your accounts: {activeAccounts.length} connected</h2>
        <p className="text-sm text-ink-3 mb-4">Use Add account to connect a new account. Use Reconnect to fix a token or permission problem. If a destination is wrong, disconnect it and add the correct account.</p>
        <div className="space-y-3">{data.accounts.map(a => {
          const latest = data.deliveries.find(d => d.account_id === a.id && d.status !== 'cancelled' && d.status !== 'queued');
          return <div className="panel p-4" key={a.id}>
            <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-3 min-w-0"><PlatformIcon platform={a.platform} size={36} /><div className="min-w-0">
              <p className="font-medium">{a.name} <span className={`badge ml-2 ${a.active ? 'badge-success' : 'badge-neutral'}`}>{a.active ? 'Connected' : 'Disconnected'}</span></p>
              <p className="text-xs text-ink-3 mt-1"><strong className="text-ink-2">{platformLabel(a.platform)}</strong> {a.username ? `@${a.username}` : ''} | ID: {a.external_id}</p>
            </div></div><div className="flex flex-wrap gap-2">
              <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => { setError(''); setEditingAccount({ ...a }); }}>Edit name</button>
              <button className="btn btn-secondary btn-sm" disabled={!!busy || !ready || !data.setup.encryption} onClick={() => connectPlatform(a.platform, a)}><RefreshCw className="w-3 h-3" />Reconnect</button>
              {a.active && <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => {
                if (!window.confirm(`Disconnect ${a.name}? Pending deliveries will be cancelled. A delivery already being sent may still publish.`)) return;
                void action('Disconnecting account', async () => { await socialRequest(`/accounts/${a.id}`, 'DELETE'); await refresh(); update({ account_ids: draft.account_ids.filter(id => id !== a.id) }); setNotice('Account disconnected. Other connections are unchanged. Cancelled posts will not restart automatically after reconnecting.'); });
              }}>Disconnect</button>}
            </div></div>
            {latest?.error && (latest.status === 'failed' || latest.status === 'uncertain') && <p className="text-xs text-warning mt-3">Last delivery: {latest.error} Check Schedule & activity before retrying.</p>}
          </div>;
        })}</div>
        {!data.accounts.length && <Empty icon={Link2} title="Connect your first channel" text="Use Add account above. You can connect multiple Pages and Instagram professional accounts." />}
      </div>
    </section>}
      </div>
    </div>
    {busy && <div className="fixed bottom-5 right-5 z-50 panel bg-surface p-3 flex items-center gap-2 shadow-lg text-sm" role="status"><Loader2 className="w-4 h-4 animate-spin text-accent" />{busy}…</div>}

    {editingAccount && <Modal title="Edit account" onClose={() => setEditingAccount(null)} busy={!!busy}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); void action('Saving account name', async () => {
        await socialRequest(`/accounts/${editingAccount.id}`, 'PUT', { name: editingAccount.name });
        setEditingAccount(null); await refresh(); setNotice('Account name updated.');
      }); }}>
        <label className="block"><span className="field-label">Account name in this workspace</span><input className="input" required maxLength={100} disabled={!!busy} value={editingAccount.name} onChange={e => setEditingAccount({ ...editingAccount, name: e.target.value })} /></label>
        <p className="text-sm text-ink-3">{platformLabel(editingAccount.platform)} | ID: {editingAccount.external_id}</p>
        <p className="text-sm text-ink-3">The ID is verified at sign-in. Use Reconnect for a permission or token problem. To use a different Page or account, disconnect this one and use Add account.</p>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <button className="btn btn-primary w-full" disabled={!!busy || !editingAccount.name.trim()}>Save name</button>
      </form>
    </Modal>}

    {metaSetup && <Modal title="Meta app setup" onClose={() => { setMetaSetup(null); setPendingMetaPlatform(null); }} busy={!!busy}>
      <MetaAppSettings settings={metaSetup} callbackUrl={`${window.location.origin}/api/social/accounts/meta/callback`} busy={!!busy} connectPlatform={pendingMetaPlatform}
        onUseToken={token => { setError(''); setMetaSetup(null); setMetaTokenForm({ token, facebook: pendingMetaPlatform !== 'instagram', instagram: pendingMetaPlatform !== 'facebook' }); setPendingMetaPlatform(null); }} onSave={value => void action('Verifying Meta app', async () => {
        setSavedMeta(await socialRequest<MetaSetupStatus>('/accounts/meta/settings', 'PUT', value));
        setMetaSetup(null); setNotice('Meta setup saved. You can connect multiple Facebook Pages and Instagram accounts.');
        if (pendingMetaPlatform) {
          const { url } = await socialRequest<{ url: string }>(`/accounts/meta/start?platform=${pendingMetaPlatform}${reconnectId ? `&reconnect_id=${encodeURIComponent(reconnectId)}` : ''}`);
          setPendingMetaPlatform(null); window.location.href = url;
        }
      })} />
      {error && <p role="alert" className="text-danger text-sm mt-3">{error}</p>}
    </Modal>}

    {metaChoices && <Modal title={metaChoices.platform === 'facebook' ? 'Choose Facebook Pages' : 'Choose Instagram accounts'} onClose={() => setMetaChoices(null)} busy={!!busy}>
      <MetaAccountPicker choices={metaChoices} selected={metaSelected} onSelect={setMetaSelected} busy={!!busy} onSave={() => void action('Connecting Meta accounts', async () => {
        await socialRequest(`/accounts/meta/sessions/${metaChoices.id}`, 'POST', { account_ids: metaSelected });
        setMetaChoices(null); setMetaSelected([]); await refresh(); setNotice('Selected Meta accounts connected. Choose them when creating a post.');
      })} />
      {error && <p role="alert" className="text-danger text-sm mt-3">{error}</p>}
    </Modal>}

    {showConnect && <Modal title="Connect Telegram channel" onClose={() => { setShowConnect(false); setAccountForm({ name: '', token: '', channel: '' }); }} busy={!!busy}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); void action('Connecting channel', async () => { await socialRequest('/accounts/telegram', 'POST', accountForm); setAccountForm({ name: '', token: '', channel: '' }); setShowConnect(false); await refresh(); setNotice('Channel connected. Choose it when creating a post.'); }); }}>
        {(!ready || !data.setup.encryption) && <div role="status" className="panel p-3 text-sm text-warning">{!ready ? 'Account storage is not ready yet. The server social database setup must be completed before saving a connection.' : 'Secure account storage is being configured. Refresh the workspace after the server restarts.'}<button type="button" className="btn btn-secondary btn-sm mt-3" disabled={!!busy} onClick={() => action('Checking connection setup', () => refresh())}>Check setup again</button></div>}
        <p className="text-sm text-ink-3">Create a bot with Telegram’s BotFather. Add it as a channel administrator with “Post Messages” permission. Connection checks permissions without sending a post.</p>
        <label className="block"><span className="field-label">Account label (optional)</span><input className="input" maxLength={100} disabled={!!busy} value={accountForm.name} onChange={e => setAccountForm({ ...accountForm, name: e.target.value })} placeholder="Education · Main channel" /></label>
        <label className="block"><span className="field-label">Bot token</span><input type="password" className="input" required autoComplete="new-password" maxLength={200} disabled={!!busy} value={accountForm.token} onChange={e => setAccountForm({ ...accountForm, token: e.target.value })} placeholder="123456789:…" /></label>
        <label className="block"><span className="field-label">Channel username or ID</span><input className="input" required maxLength={100} disabled={!!busy} value={accountForm.channel} onChange={e => setAccountForm({ ...accountForm, channel: e.target.value })} placeholder="@yourchannel or -100…" /></label>
        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
        <p className="text-xs text-ink-3">The bot token is encrypted on the server and is never returned to the browser after saving.</p><button className="btn btn-primary w-full" disabled={!!busy || !ready || !data.setup.encryption}>Verify & connect</button>
      </form>
    </Modal>}
    {metaTokenForm && <Modal title="Connect with Page access token" onClose={() => { setMetaTokenForm(null); setShowMetaToken(false); }} busy={!!busy}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); void action('Connecting Facebook/Instagram', async () => {
        const platforms = [metaTokenForm.facebook && 'facebook', metaTokenForm.instagram && 'instagram'].filter(Boolean);
        const result = await socialRequest<{ accounts: SocialAccount[]; warning: string | null }>('/accounts/meta/token', 'POST', { token: metaTokenForm.token, platforms });
        setMetaTokenForm(null); setShowMetaToken(false); await refresh();
        setNotice(`Connected: ${result.accounts.map(a => `${a.name} (${platformLabel(a.platform)})`).join(', ')}.${result.warning ? ' ' + result.warning : ''}`);
      }); }}>
        <p className="text-sm text-ink-3">In Graph API Explorer, choose your app and Page and generate a Page access token (pages_manage_posts, pages_read_engagement; for Instagram also instagram_basic, instagram_content_publish). A token that shows “Expires: Never” in the Access Token Debugger works best. Connecting never publishes anything.</p>
        <label className="block"><span className="field-label">Page access token (EAA…)</span><div className="flex gap-2">
          <input className="input font-mono" type="text" name="meta-page-token-input" autoComplete="off" spellCheck={false} data-lpignore="true" data-1p-ignore="true" required maxLength={1100} disabled={!!busy}
            style={showMetaToken ? undefined : { WebkitTextSecurity: 'disc' } as React.CSSProperties} value={metaTokenForm.token} onChange={e => setMetaTokenForm({ ...metaTokenForm, token: e.target.value.replace(/\s+/g, '') })} placeholder="EAA…" />
          <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => setShowMetaToken(v => !v)}>{showMetaToken ? 'Hide' : 'Show'}</button></div></label>
        <div className="flex gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" className="accent-orange-500" checked={metaTokenForm.facebook} onChange={e => setMetaTokenForm({ ...metaTokenForm, facebook: e.target.checked })} />Facebook Page</label>
          <label className="flex items-center gap-2"><input type="checkbox" className="accent-orange-500" checked={metaTokenForm.instagram} onChange={e => setMetaTokenForm({ ...metaTokenForm, instagram: e.target.checked })} />Linked Instagram account</label>
        </div>
        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
        <p className="text-xs text-ink-3">The token is encrypted on the server and is never shown in the browser again. Add more Pages with a separate token for each.</p>
        <button className="btn btn-primary w-full" disabled={!!busy || !metaTokenForm.token || (!metaTokenForm.facebook && !metaTokenForm.instagram)}>Verify & connect</button>
      </form>
    </Modal>}
    {editingVideo && <Modal title="Edit video" onClose={() => setEditingVideo(null)} busy={!!busy}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); void action('Saving video', async () => {
        await socialRequest(`/assets/${editingVideo.id}`, 'PUT', { name: editingVideo.name, folder_id: editingVideo.folder_id });
        if (editingVideo.transcriptChanged) {
          if (editingVideo.transcript.trim()) await socialRequest(`/assets/${editingVideo.id}/transcript`, 'PUT', { name: editingVideo.transcript_name || 'transcript.txt', text: editingVideo.transcript });
          else await socialRequest(`/assets/${editingVideo.id}/transcript`, 'DELETE');
        }
        setEditingVideo(null); await refresh(); setNotice('Video updated.');
      }); }}>
        <VideoThumbnail assetId={editingVideo.id} />
        <label className="block"><span className="field-label">Name</span><input className="input" required maxLength={196} disabled={!!busy} value={editingVideo.name} onChange={e => setEditingVideo({ ...editingVideo, name: e.target.value })} /></label>
        <label className="block"><span className="field-label">Folder</span><select className="select" disabled={!!busy} value={editingVideo.folder_id || ''} onChange={e => setEditingVideo({ ...editingVideo, folder_id: e.target.value || null })}><option value="">Unfiled</option>{data.folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2"><span className="field-label mb-0 flex items-center gap-1.5"><FileText className="w-4 h-4" />Transcript</span>
            <span className="flex items-center gap-1.5">
              <label className="btn btn-secondary btn-xs cursor-pointer"><Upload />{editingVideo.transcript_name || editingVideo.transcript ? 'Replace file' : 'Upload file'}<input className="sr-only" type="file" accept=".txt,.srt,.vtt,.md,text/plain" disabled={!!busy} onChange={e => { void pickTranscriptFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
              {(editingVideo.transcript_name || editingVideo.transcript) && <button type="button" className="btn btn-danger btn-xs" disabled={!!busy} onClick={() => setEditingVideo({ ...editingVideo, transcript: '', transcript_name: null, transcriptChanged: true })}><Trash2 />Remove</button>}
            </span></div>
          <textarea className="textarea min-h-36 text-sm" disabled={!!busy} maxLength={60000} placeholder="Paste or type the transcript here, or upload a TXT / SRT / VTT / MD file. It stays with this video and is used by AI when you write captions." value={editingVideo.transcript} onChange={e => setEditingVideo({ ...editingVideo, transcript: e.target.value, transcript_name: editingVideo.transcript_name || 'transcript.txt', transcriptChanged: true })} />
          <p className="text-xs text-ink-3">{editingVideo.transcript.length.toLocaleString()} / 60,000 characters</p>
        </div>
        <p className="text-xs text-ink-3">The video file itself is not changed. Posts already published keep their original title.</p>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <button className="btn btn-primary w-full" disabled={!!busy || !editingVideo.name.trim()}><Save className="w-4 h-4" />Save changes</button>
      </form>
    </Modal>}
    {discordForm && <Modal title="Connect Discord channel" onClose={() => setDiscordForm(null)} busy={!!busy}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); void action('Connecting Discord', async () => { await socialRequest('/accounts/discord', 'POST', discordForm); setDiscordForm(null); await refresh(); setNotice('Discord channel connected. Add more channels with Add another account.'); }); }}>
        <p className="text-sm text-ink-3">In your Discord server: Server Settings → Integrations → Webhooks → New Webhook → choose the channel → Copy Webhook URL. Create one webhook per channel and add each as its own account. Connecting never sends a message.</p>
        <label className="block"><span className="field-label">Account label (optional)</span><input className="input" maxLength={100} disabled={!!busy} value={discordForm.name} onChange={e => setDiscordForm({ ...discordForm, name: e.target.value })} placeholder="Community · announcements" /></label>
        <label className="block"><span className="field-label">Webhook URL</span><input type="password" className="input" required autoComplete="new-password" maxLength={300} disabled={!!busy} value={discordForm.webhook} onChange={e => setDiscordForm({ ...discordForm, webhook: e.target.value })} placeholder="https://discord.com/api/webhooks/…" /></label>
        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
        <p className="text-xs text-ink-3">The webhook URL is encrypted on the server and is never shown again.</p><button className="btn btn-primary w-full" disabled={!!busy || !ready || !data.setup.encryption}>Verify & connect</button>
      </form>
    </Modal>}
    {editingSchedule && <Modal title="Edit scheduled post" onClose={() => { setEditingSchedule(null); setEditVideo(null); }} busy={!!busy}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); void action('Updating schedule', async () => {
        let edited = { ...editingSchedule };
        if (editVideo) { const asset = await uploadSocialVideo(editVideo, edited.folder_id, setProgress); edited.asset_id = asset.id; setData(d => ({ ...d, assets: [asset, ...d.assets] })); }
        validateSocialPublish(edited, data.accounts);
        await socialRequest(`/posts/${editingSchedule.id}/schedule`, 'PUT', { title: edited.title, caption: edited.caption, asset_id: edited.asset_id, youtube_made_for_kids: edited.youtube_made_for_kids, youtube_tags: edited.youtube_tags, scheduled_at: edited.scheduled_at });
        setEditingSchedule(null); setEditVideo(null); await refresh(); setNotice('Scheduled post updated.');
      }); }}>
        <p className="text-xs text-ink-3">Updates all queued destinations for this post: {accountNames(editingSchedule.account_ids)}. The current schedule remains active until you save.</p>
        <label className="block"><span className="field-label">Title</span><input className="input" required maxLength={200} disabled={!!busy} value={editingSchedule.title} onChange={e => setEditingSchedule({ ...editingSchedule, title: e.target.value })} /></label>
        <label className="block"><span className="field-label">Caption</span><textarea className="textarea min-h-36" maxLength={editingSchedule.asset_id ? 1024 : 4096} disabled={!!busy} value={editingSchedule.caption} onChange={e => setEditingSchedule({ ...editingSchedule, caption: e.target.value })} /></label>
        <div className="space-y-2"><span className="field-label">Video</span><select aria-label="Replace scheduled video" className="select" disabled={!!busy || !!editVideo} value={editingSchedule.asset_id || ''} onChange={e => setEditingSchedule({ ...editingSchedule, asset_id: e.target.value || null })}><option value="">No video</option>{data.assets.filter(a => a.status === 'ready').map(a => <option key={a.id} value={a.id}>{a.name} · {sizeLabel(a.size)}</option>)}</select><label className="btn btn-secondary btn-sm cursor-pointer"><Upload className="w-4 h-4" />{editVideo ? 'Change selected file' : 'Upload replacement MP4'}<input type="file" className="sr-only" accept="video/mp4,.mp4" disabled={!!busy} onChange={e => { const file = e.target.files?.[0]; if (file) { if (!/\.mp4$/i.test(file.name) || file.size <= 0 || file.size > SOCIAL_MAX_VIDEO_BYTES) { setError('Choose an MP4 up to 2 GB.'); } else { setError(''); setEditVideo(file); } } e.target.value = ''; }} /></label>{editVideo && <p className="text-xs text-ink-3">Selected: {editVideo.name} · {sizeLabel(editVideo.size)} <button type="button" className="text-accent" onClick={() => setEditVideo(null)}>Remove</button></p>}{busy === 'Updating schedule' && editVideo && <p role="status" className="text-xs">Uploading replacement… {progress}%</p>}</div>
        {data.accounts.some(a => a.platform === 'youtube' && editingSchedule.account_ids.includes(a.id)) && <YouTubeTags value={editingSchedule.youtube_tags ?? null} disabled={!!busy} onChange={youtube_tags => setEditingSchedule({ ...editingSchedule, youtube_tags })} />}
        {data.accounts.some(a => a.platform === 'youtube' && editingSchedule.account_ids.includes(a.id)) && <YouTubeAudience value={editingSchedule.youtube_made_for_kids ?? null} disabled={!!busy} onChange={youtube_made_for_kids => setEditingSchedule({ ...editingSchedule, youtube_made_for_kids })} />}
        <label className="block"><span className="field-label">Schedule · {timezone}</span><input className="input" type="datetime-local" required disabled={!!busy} value={inputTime(editingSchedule.scheduled_at)} onChange={e => setEditingSchedule({ ...editingSchedule, scheduled_at: e.target.value ? new Date(e.target.value).toISOString() : null })} /></label>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <button className="btn btn-primary w-full" disabled={!!busy || !editingSchedule.scheduled_at}><Save className="w-4 h-4" />Save changes</button>
      </form>
    </Modal>}
    {review && <Modal title={draft.scheduled_at ? 'Review scheduled post' : 'Review publishing queue'} onClose={() => setReview(false)} busy={!!busy}>
      <div className="space-y-4 text-sm"><div className="panel p-4 space-y-2"><h3 className="font-semibold">{draft.title}</h3>{currentAsset && <p className="text-ink-3">Video: {currentAsset.name}</p>}<p className="whitespace-pre-wrap max-h-56 overflow-auto">{draft.caption || '(Video without a caption)'}</p></div>{selectedPlatforms.includes('youtube') && <p>YouTube tags: {draft.youtube_tags?.join(', ') || 'No separate tags selected'}</p>}{selectedPlatforms.includes('youtube') && <p>YouTube audience: {youtubeAudienceLabel(draft.youtube_made_for_kids)}</p>}<p><span className="text-ink-3">Destinations: </span>{accountNames(draft.account_ids)}</p><p><span className="text-ink-3">When: </span>{when(draft.scheduled_at)} · {timezone}</p>{draft.variants && Object.keys(draft.variants).length > 0 && <div className="panel p-3 space-y-1.5 max-h-56 overflow-auto"><p className="text-xs font-semibold">Each account gets:</p>{draft.account_ids.map(id => { const a = data.accounts.find(x => x.id === id), own = contentFor(draft, id); return <p key={id} className="text-xs flex items-center gap-1.5">{a && <PlatformIcon platform={a.platform} size={14} />}<strong className="shrink-0">{a?.name || 'Account'}:</strong><span className="truncate">{own.title}</span><span className="text-ink-3 shrink-0">· {when(own.scheduled_at)}{own.custom ? '' : ' · shared'}</span></p>; })}</div>}<p className="text-xs text-ink-3">Each selected channel will receive this post. Cancellation is available only before the worker starts sending it.</p>{error && <p role="alert" className="text-danger">{error}</p>}<button className="btn btn-primary w-full" disabled={!!busy} onClick={() => void approvePlan()}><CheckCircle2 className="w-4 h-4" />Confirm & {draft.scheduled_at ? 'schedule' : 'queue'}</button></div>
    </Modal>}
  </main>;
}
/** A show/hide preference kept in this browser; falls back silently when storage is blocked. */
function useRememberedFlag(key: string, initial: boolean) {
  const [value, setValue] = useState(() => { try { const saved = localStorage.getItem(key); return saved === null ? initial : saved === '1'; } catch { return initial; } });
  useEffect(() => { try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* storage unavailable */ } }, [key, value]);
  return [value, setValue] as const;
}
function Empty({ icon: Icon, title, text }: { icon: typeof Share2; title: string; text: string }) {
  return <div className="text-center py-12 px-4"><Icon className="w-9 h-9 mx-auto text-accent/60 mb-4" /><h3 className="font-medium">{title}</h3><p className="text-sm text-ink-3 max-w-md mx-auto mt-2">{text}</p></div>;
}
function Modal({ title, children, onClose, busy }: { title: string; children: React.ReactNode; onClose: () => void; busy: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); return () => dialog.current?.close(); }, []);
  return <dialog ref={dialog} aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }} className="m-auto p-0 w-[calc(100%-2rem)] max-w-lg max-h-[90vh] rounded-2xl border border-line bg-surface text-ink backdrop:bg-black/70"><div className="p-5 sm:p-6"><div className="flex items-center justify-between gap-3 mb-5"><h2 className="font-semibold text-lg">{title}</h2><button className="btn btn-ghost btn-sm" aria-label="Close dialog" disabled={busy} onClick={onClose}><X className="w-4 h-4" /></button></div>{children}</div></dialog>;
}

