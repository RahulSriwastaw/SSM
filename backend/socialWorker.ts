import { socialDb as adminDb } from './socialStore.js';
import { LocalSocialStore } from './socialLocalStore.js';
import { loadAccess } from './auth.js';
import { decryptSocialToken } from './socialCrypto.js';
import { TelegramFailure, telegramCall } from './socialTelegram.js';
import { YoutubeFailure, publishYoutubeVideo, youtubeAccessToken } from './socialYoutube.js';
import { MetaFailure, publishFacebookPost, publishInstagramReel, type MetaSettings } from './socialMeta.js';
import { DiscordFailure, publishDiscordPost } from './socialDiscord.js';
import { presignR2, r2Key, r2SettingsFor } from './socialR2.js';
import { loadThumbnail, thumbnailLink } from './socialImages.js';
import { LinkedInFailure, publishLinkedInPost } from './socialLinkedIn.js';
import { fileSource, readAll, remoteSource, type VideoSource } from './socialVideoSource.js';
import { telegramMaxBytes } from './socialTelegram.js';
import { contentFor, formatBytes, hashtagTags, normalizeYoutubeTags, PLATFORM_VIDEO_LIMITS } from '../services/socialMedia.js';
import fs from 'node:fs';

const IN_MEMORY_BYTES = 50 * 1024 * 1024;

const SUPPORTED_PLATFORMS = new Set(['telegram', 'youtube', 'facebook', 'instagram', 'discord', 'linkedin']);
const defaultChannels = { discord: publishDiscordPost, linkedin: publishLinkedInPost };
export async function runSocialWorker(db = adminDb, publish = telegramCall, accessFor = loadAccess, publishYoutube = publishYoutubeVideo, refreshYoutube = youtubeAccessToken, fetchBytes: typeof fetch = fetch, publishFacebook = publishFacebookPost, publishInstagram = publishInstagramReel, channels: Partial<typeof defaultChannels> = {}) {
  const publishDiscord = channels.discord || defaultChannels.discord, publishLinkedIn = channels.linkedin || defaultChannels.linkedin;
  if (!db) throw new Error('Social database is not configured.');
  const beat = await db.from('social_worker_state').upsert({ id: 1, last_run_at: new Date().toISOString() });
  if (beat.error) throw new Error('Run the social database migration first.');
  const { data: rows, error } = await db.rpc('social_claim');
  if (error) throw new Error('Could not claim publishing work.');
  const delivery = rows?.[0];
  if (!delivery) return { processed: 0 };
  let sent = false;
  const cleanups: (() => Promise<void>)[] = [];
  // Long uploads (up to 2 GB) keep the claim fresh so they are not mistaken for a crashed worker after five minutes.
  const heartbeat = setInterval(() => {
    void Promise.resolve(db.from('social_deliveries').update({ claimed_at: new Date().toISOString() }).eq('id', delivery.id).eq('status', 'processing')).catch(() => undefined);
  }, 60000);
  heartbeat.unref?.();
  try {
    const [a, p] = await Promise.all([
      db.from('social_accounts').select('*').eq('id', delivery.account_id).eq('owner_uid', delivery.owner_uid).single(),
      db.from('social_posts').select('*').eq('id', delivery.post_id).eq('owner_uid', delivery.owner_uid).single(),
    ]);
    if (a.error || p.error || !a.data.active || !SUPPORTED_PLATFORMS.has(a.data.platform)) throw new Error('Account or post unavailable. Reconnect the channel.');
    const access = await accessFor(delivery.owner_uid);
    if (access.status === 'blocked') throw new Error('Publishing paused because this app account is blocked.');
    // This account gets its own title / caption / tags when the post has a version for it.
    const own = contentFor(p.data, a.data.id);
    p.data = { ...p.data, title: own.title, caption: own.caption, youtube_tags: own.youtube_tags };
    let token = decryptSocialToken(a.data.token_enc, delivery.owner_uid);
    let metaSettings: MetaSettings | undefined;
    if ((a.data.platform === 'facebook' || a.data.platform === 'instagram') && token.startsWith('{')) {
      try {
        const credential = JSON.parse(token);
        if (typeof credential.token !== 'string' || !credential.settings?.secret || !credential.settings?.appId) throw new Error();
        token = credential.token; metaSettings = credential.settings;
      } catch { throw new Error('Meta account credential is invalid. Reconnect this account.'); }
    }
    // Small videos (≤ 50 MB) are read into memory as before; larger ones stay a `source`
    // that publishers read in parts or stream from disk.
    let video: string | undefined, localVideo: Buffer | undefined, source: VideoSource | undefined;
    let cloudVideoUrl: (() => Promise<string>) | undefined;
    if (p.data.asset_id) {
      const asset = await db.from('social_assets').select('*').eq('id', p.data.asset_id).eq('owner_uid', delivery.owner_uid).eq('status', 'ready').single();
      if (asset.error) throw new Error('Video unavailable.');
      if (asset.data.storage_backend === 'r2') {
        const settings = await r2SettingsFor(db, delivery.owner_uid, asset.data.storage_bucket);
        const key = r2Key(asset.data.storage_path);
        cloudVideoUrl = () => presignR2(settings, 'GET', key, 3600);
        if (a.data.platform === 'instagram') { /* fetched by Instagram from the link; nothing to read here */ }
        else if (Number(asset.data.size) > IN_MEMORY_BYTES) source = remoteSource(Number(asset.data.size), () => presignR2(settings, 'GET', key, 900), fetchBytes);
        else {
          const response = await fetchBytes(await presignR2(settings, 'GET', key, 900));
          if (!response.ok) throw new Error('Could not read the video from cloud storage. Check the bucket and retry.');
          localVideo = Buffer.from(await response.arrayBuffer());
        }
      } else if (db instanceof LocalSocialStore) {
        const file = db.mediaPath(asset.data.storage_path);
        let size: number;
        try { size = fs.statSync(file).size; } catch { throw new Error('The video file is missing on this computer. Upload it again.'); }
        if (size > IN_MEMORY_BYTES) source = fileSource(file, size); else localVideo = db.readMedia(asset.data.storage_path);
      }
      const url = localVideo || source || cloudVideoUrl ? null : await db.storage.from('social-media').createSignedUrl(asset.data.storage_path, 600);
      if (url?.error) throw new Error('Could not prepare the video for publishing.');
      video = url?.data.signedUrl;
      if (source) {
        const limit = a.data.platform === 'telegram' ? telegramMaxBytes() : PLATFORM_VIDEO_LIMITS[a.data.platform];
        if (limit && source.size > limit) throw new Error(`This ${formatBytes(source.size)} video is larger than ${a.data.platform} accepts (${formatBytes(limit)}). Remove this channel or use a smaller video.`);
      }
    }
    // Some platforms take a whole file in one request: stream it from disk (downloading cloud videos first).
    const streamedFile = async () => {
      const file = await source!.file(); cleanups.push(file.cleanup);
      return fs.openAsBlob(file.path, { type: 'video/mp4' });
    };
    // Custom thumbnail (this account's own, else the post's). A thumbnail problem never stops the video:
    // it is reported as a note on the published delivery instead.
    const notes: string[] = [];
    const thumbnailId = p.data.asset_id ? own.thumbnail_id : null;
    const thumbnail = async (small = false) => {
      if (!thumbnailId) return null;
      try { return await loadThumbnail(db, delivery.owner_uid, thumbnailId, small); }
      catch { notes.push('Published without the custom thumbnail (the image could not be read).'); return null; }
    };
    let publishedUrl: string | null = null;
    if (a.data.platform === 'youtube') {
      if (typeof p.data.youtube_made_for_kids !== 'boolean') throw new Error('Choose Yes or No for the YouTube audience before publishing.');
      if (!p.data.asset_id) throw new Error('YouTube posts require a video.');
      const bytes = localVideo || (video ? Buffer.from(await (await fetchBytes(video)).arrayBuffer()) : undefined);
      if (!bytes && !source) throw new Error('Video unavailable.');
      const accessToken = await refreshYoutube(token);
      const result = await publishYoutube(accessToken, { title: p.data.title.slice(0, 100), description: p.data.caption, ...(bytes ? { bytes } : { source }), tags: p.data.youtube_tags == null ? hashtagTags(p.data.caption) : normalizeYoutubeTags(p.data.youtube_tags), madeForKids: p.data.youtube_made_for_kids, thumbnail: await thumbnail() });
      sent = true;
      publishedUrl = result.url;
      if (result.note) notes.push(result.note);
    } else if (a.data.platform === 'facebook' || a.data.platform === 'instagram') {
      let bytes = localVideo;
      if (!bytes && video) {
        const response = await fetchBytes(video);
        if (!response.ok) throw new Error('Could not read the video for Meta publishing.');
        bytes = Buffer.from(await response.arrayBuffer());
      }
      // Instagram fetches cloud videos itself from a temporary link (Meta's standard Reels flow).
      const igUrl = a.data.platform === 'instagram' && cloudVideoUrl ? await cloudVideoUrl() : undefined;
      if (a.data.platform === 'instagram' && !igUrl && !bytes && source) bytes = await readAll(source, PLATFORM_VIDEO_LIMITS.instagram);
      if (a.data.platform === 'instagram' && !igUrl && !bytes) throw new Error('Instagram requires an uploaded MP4 video.');
      // Instagram reads the cover image from a link, which only cloud storage can provide.
      let coverUrl: string | null = null;
      if (a.data.platform === 'instagram' && thumbnailId) {
        coverUrl = await thumbnailLink(db, delivery.owner_uid, thumbnailId).catch(() => null);
        if (!coverUrl) notes.push('Published without the custom cover: Instagram needs the thumbnail in cloud video storage (Accounts → Video storage).');
      }
      const result = a.data.platform === 'facebook'
        ? await publishFacebook(token, a.data.external_id, { title: p.data.title, caption: p.data.caption, bytes, ...(!bytes && source ? { file: await streamedFile() } : {}), thumb: bytes || source ? await thumbnail() : null, settings: metaSettings })
        : await publishInstagram(token, a.data.external_id, { caption: p.data.caption, ...(igUrl ? { videoUrl: igUrl } : { bytes: bytes! }), coverUrl, settings: metaSettings });
      sent = true; publishedUrl = result.url;
    } else if (a.data.platform === 'discord' || a.data.platform === 'linkedin') {
      let credential: any;
      try { credential = JSON.parse(token); if (!credential || typeof credential !== 'object') throw new Error(); }
      catch { throw new Error(`${a.data.platform === 'discord' ? 'Discord' : 'LinkedIn'} credential is invalid. Reconnect this account.`); }
      let bytes = localVideo;
      if (!bytes && video) {
        const response = await fetchBytes(video);
        if (!response.ok) throw new Error('Could not read the video for publishing.');
        bytes = Buffer.from(await response.arrayBuffer());
      }
      const result = a.data.platform === 'discord'
        ? await publishDiscord(credential, { caption: p.data.caption, bytes })
        : await publishLinkedIn(credential, a.data.external_id, { title: p.data.title, caption: p.data.caption, ...(bytes ? { bytes } : source ? { source } : {}), thumbnail: bytes || source ? await thumbnail() : null });
      sent = true; publishedUrl = result.url;
    } else {
      let multipart: FormData | undefined;
      if (localVideo || source) {
        multipart = new FormData(); multipart.set('chat_id', a.data.external_id); multipart.set('caption', p.data.caption); multipart.set('supports_streaming', 'true');
        multipart.set('video', localVideo ? new Blob([new Uint8Array(localVideo)], { type: 'video/mp4' }) : await streamedFile(), 'video.mp4');
        // Telegram takes a small JPEG (≤ 200 KB, ≤ 320 px) as the video thumbnail.
        const small = await thumbnail(true);
        if (small) multipart.set('thumbnail', new Blob([new Uint8Array(small.bytes)], { type: 'image/jpeg' }), 'thumb.jpg');
      }
      const result = await publish(token, video || localVideo || source ? 'sendVideo' : 'sendMessage', multipart || (video
        ? { chat_id: a.data.external_id, video, caption: p.data.caption, supports_streaming: true }
        : { chat_id: a.data.external_id, text: p.data.caption }));
      sent = true;
      if (!Number.isSafeInteger(result?.message_id) || result.message_id <= 0) throw new Error('Telegram publish receipt is incomplete.');
      publishedUrl = a.data.username ? `https://t.me/${a.data.username}/${result.message_id}`
        : /^-100\d+$/.test(a.data.external_id) ? `https://t.me/c/${a.data.external_id.slice(4)}/${result.message_id}` : null;
    }
    const saved = await db.from('social_deliveries').update({ status: 'published', published_at: new Date().toISOString(), published_url: publishedUrl, error: notes.length ? notes.join(' ').slice(0, 300) : null })
      .eq('id', delivery.id).eq('status', 'processing');
    if (saved.error) throw new Error('Publish receipt could not be saved.');
    return { processed: 1, status: 'published' };
  } catch (error) {
    const uncertain = sent || error instanceof TelegramFailure && error.uncertain || error instanceof YoutubeFailure && error.uncertain || error instanceof MetaFailure && error.uncertain || error instanceof DiscordFailure && error.uncertain || error instanceof LinkedInFailure && error.uncertain;
    const message = uncertain ? 'Delivery could have succeeded. Check the channel before creating another post.'
      : error instanceof Error ? error.message : 'Publishing failed.';
    // No raw provider responses or token-bearing URLs ever reach logs or clients.
    await db.from('social_deliveries').update({ status: uncertain ? 'uncertain' : 'failed', error: message.slice(0, 300) })
      .eq('id', delivery.id).eq('status', 'processing');
    return { processed: 1, status: uncertain ? 'uncertain' : 'failed' };
  } finally {
    clearInterval(heartbeat);
    for (const cleanup of cleanups) await cleanup().catch(() => undefined);
  }
}
