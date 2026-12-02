import type { Express, RequestHandler, Response } from 'express';
import express from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { socialDb as adminDb, localSocialStore } from './socialStore.js';
import { encryptSocialToken, socialEncryptionReady, signSocialState, verifySocialState } from './socialCrypto.js';
import { telegramMaxBytes, verifyTelegramChannel } from './socialTelegram.js';
import { exchangeYoutubeCode, youtubeAuthUrl, youtubeChannelInfo, youtubeOAuthReady } from './socialYoutube.js';
import { registerAccountEditRoutes } from './socialAccountRoutes.js';
import { verifyDiscordWebhook } from './socialDiscord.js';
import { abortMultipartR2, completeMultipartR2, createMultipartR2, headR2, listPartsR2, loadR2Settings, presignPartR2, presignR2, r2Key, r2SettingsFor, uploadPartR2 } from './socialR2.js';
import { registerR2Routes } from './socialR2Routes.js';
import { saveThumbnail, thumbnailPreview } from './socialImages.js';
import { deleteObjectCompletely, enforceStorageQuota } from './socialStorageQuota.js';
import { exchangeLinkedInCode, linkedinAuthUrl, linkedinOAuthReady, linkedinProfile, LinkedInFailure } from './socialLinkedIn.js';
import { registerMetaRoutes } from './socialMetaRoutes.js';
import { runSocialWorker } from './socialWorker.js';
import { isSocialId, SOCIAL_MAX_VIDEO_BYTES, SOCIAL_UPLOAD_PART_BYTES, validateSocialDraft, validateSocialPublish } from '../services/socialMedia.js';

const accountFields = 'id,platform,name,external_id,username,active';
const assetFields = 'id,name,size,folder_id,status,created_at,transcript_name';
const postFields = 'id,title,caption,youtube_tags,youtube_made_for_kids,transcript,folder_id,asset_id,account_ids,scheduled_at,state,created_at,variants,thumbnail_id';
const deliveryFields = 'id,post_id,account_id,status,scheduled_at,attempts,error,published_url,published_at';
const owner = (res: Response) => res.locals.user.uid as string;
const check = (error: unknown) => { if (error) throw new Error('Social database operation failed. Check the migration and try again.'); };
const safeId = (v: unknown) => { if (!isSocialId(v)) throw new Error('Invalid item ID.'); return v; };
const text = (v: unknown, label: string, max: number) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`${label} is required (up to ${max} characters).`); return v.trim(); };

// Legacy tools support anonymous soft mode; social credentials and private media
// must always belong to a verified, signed-in Firebase user.
export const requireSocialIdentity: RequestHandler = (_req, res, next) => {
  if (!res.locals.user?.uid || res.locals.user.uid === 'anonymous') return void res.status(401).json({ error: 'Sign in to use Social Media Manager.', code: 'auth_required' });
  next();
};
export function validSocialWorkerSecret(actual: string, secret: string) {
  const given = Buffer.from(actual), expected = Buffer.from(`Bearer ${secret}`);
  return secret.length >= 32 && given.length === expected.length && timingSafeEqual(given, expected);
}

export function registerSocialRoutes(app: Express, auth: RequestHandler) {
  registerMetaRoutes(app, [auth, requireSocialIdentity], adminDb);
  registerAccountEditRoutes(app, [auth, requireSocialIdentity], adminDb);
  registerR2Routes(app, [auth, requireSocialIdentity], adminDb);
  if (localSocialStore) {
    app.get('/api/social/local-media', (req, res) => {
      const p = typeof req.query.token === 'string' ? localSocialStore.verifyMedia(req.query.token, 'read') : null;
      if (!p) return res.status(401).json({ error: 'Preview link expired.' });
      res.set('Cache-Control', 'private, no-store'); // The path is built by the server (hash of a signed storage path). It lives under ".social-data",
      // which Express skips by default as a dot-folder, so allow it explicitly.
      if (p.includes('/thumbs/')) return void res.type(p.endsWith('.png') ? 'image/png' : 'image/jpeg').sendFile(localSocialStore.imagePath(p), { dotfiles: 'allow' });
      res.type('video/mp4').sendFile(localSocialStore.mediaPath(p), { dotfiles: 'allow' });
    });
  }
  app.get('/api/social/worker', async (req, res) => {
    const secret = process.env.SOCIAL_CRON_SECRET || process.env.CRON_SECRET || '';
    const actual = req.get('authorization') || '';
    if (!validSocialWorkerSecret(actual, secret)) return res.status(401).json({ error: 'Not authorized.' });
    try { res.json(await runSocialWorker()); } catch { res.status(503).json({ error: 'Worker unavailable. Check social database setup.' }); }
  });
  // Google redirects the browser here directly after consent: no session cookie or bearer
  // token is present, so the signed `state` (set by /accounts/youtube/start) is the only
  // proof of who is connecting. Never trust req.query beyond that signature.
  app.get('/api/social/accounts/youtube/callback', async (req, res) => {
    try {
      const state = typeof req.query.state === 'string' ? verifySocialState(req.query.state) : null;
      const uid = state && typeof state.uid === 'string' ? state.uid : null;
      if (!uid) throw new Error('Connection link expired or is invalid.');
      if (req.query.error) throw new Error('Google sign-in was cancelled.');
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      if (!code || !adminDb || !youtubeOAuthReady() || !socialEncryptionReady()) throw new Error('YouTube connection could not be completed.');
      const { refreshToken, accessToken } = await exchangeYoutubeCode(code);
      const info = await youtubeChannelInfo(accessToken);
      const result = await adminDb.from('social_accounts').upsert({ ...info, owner_uid: uid, platform: 'youtube',
        token_enc: encryptSocialToken(refreshToken, uid), active: true }, { onConflict: 'owner_uid,platform,external_id' }).select('id').single();
      if (result.error) throw new Error('Could not save this connection.');
      res.redirect('/social-manager?social=youtube_connected');
    } catch { res.redirect('/social-manager?social=youtube_error'); }
  });
  // Same model as YouTube: LinkedIn redirects here without a session, so only the signed,
  // provider-bound state identifies the owner.
  app.get('/api/social/accounts/linkedin/callback', async (req, res) => {
    try {
      const state = typeof req.query.state === 'string' ? verifySocialState(req.query.state) : null;
      const uid = state && state.provider === 'linkedin' && typeof state.uid === 'string' ? state.uid : null;
      if (!uid) throw new Error();
      if (req.query.error) throw new Error();
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      if (!code || !adminDb || !linkedinOAuthReady() || !socialEncryptionReady()) throw new Error();
      const credential = await exchangeLinkedInCode(code);
      const profile = await linkedinProfile(credential.token);
      const previous = await adminDb.from('social_accounts').select('id,name').eq('owner_uid', uid).eq('platform', 'linkedin').eq('external_id', profile.external_id);
      const result = await adminDb.from('social_accounts').upsert({ ...profile, name: previous.data?.[0]?.name || profile.name, owner_uid: uid, platform: 'linkedin',
        token_enc: encryptSocialToken(JSON.stringify(credential), uid), active: true }, { onConflict: 'owner_uid,platform,external_id' }).select('id').single();
      if (result.error) throw new Error();
      res.redirect('/social-manager?social=linkedin_connected');
    } catch (e) {
      const message = e instanceof LinkedInFailure ? e.message : 'LinkedIn connection was cancelled or could not be completed. Try again.';
      res.redirect(`/social-manager?social=linkedin_error&message=${encodeURIComponent(message)}`);
    }
  });
  app.get('/api/social', auth, requireSocialIdentity, async (_req, res) => {
    const empty = { accounts: [], folders: [], assets: [], posts: [], deliveries: [] };
    if (!adminDb) return res.json({ ...empty, setup: { database: false, encryption: socialEncryptionReady(), scheduler: false, message: 'Server database setup is required. See SOCIAL_MEDIA_MANAGER.md.' } });
    const uid = owner(res);
    const results = await Promise.all([
      adminDb.from('social_accounts').select(accountFields).eq('owner_uid', uid).order('created_at', { ascending: false }),
      adminDb.from('social_folders').select('id,name,account_ids').eq('owner_uid', uid).order('created_at'),
      adminDb.from('social_assets').select(assetFields).eq('owner_uid', uid).order('created_at', { ascending: false }).limit(200),
      adminDb.from('social_posts').select(postFields).eq('owner_uid', uid).order('created_at', { ascending: false }).limit(200),
      adminDb.from('social_deliveries').select(deliveryFields).eq('owner_uid', uid).order('created_at', { ascending: false }).limit(500),
      adminDb.from('social_worker_state').select('last_run_at').eq('id', 1).maybeSingle(),
    ]);
    if (results.some(r => r.error)) return res.json({ ...empty, setup: { database: false, encryption: socialEncryptionReady(), scheduler: false, message: 'Social database is unavailable. Run supabase_social_schema.sql and check the private social-media bucket.' } });
    res.json({ accounts: results[0].data, folders: results[1].data, assets: results[2].data, posts: results[3].data, deliveries: results[4].data,
      setup: { database: true, encryption: socialEncryptionReady(), storage: localSocialStore ? 'local' : 'supabase', telegramMaxBytes: telegramMaxBytes(), scheduler: !!results[5].data?.last_run_at && Date.now() - Date.parse(results[5].data.last_run_at) < 180000 } });
  });
  // All mutations share existing Firebase verification and app access checks.
  app.use('/api/social', auth, requireSocialIdentity, (req, res, next) => {
    if (req.path === '/plan') return next();
    if (!adminDb) return res.status(503).json({ error: 'Configure the social database first.' });
    next();
  });
  app.post('/api/social/accounts/telegram', async (req, res) => {
    try {
      if (!socialEncryptionReady()) return res.status(503).json({ error: 'Server token encryption is not configured.' });
      const token = text(req.body?.token, 'Bot token', 200);
      if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('Enter a valid Telegram bot token.');
      const channel = text(req.body?.channel, 'Channel', 100);
      if (!/^(@[A-Za-z0-9_]{5,}|-100\d+)$/.test(channel)) throw new Error('Use @channelusername or a numeric -100… channel ID.');
      const verified = await verifyTelegramChannel(token, channel);
      const uid = owner(res);
      const result = await adminDb!.from('social_accounts').upsert({ ...verified, owner_uid: uid, platform: 'telegram',
        name: typeof req.body?.name === 'string' && req.body.name.trim() ? text(req.body.name, 'Account name', 100) : verified.name,
        token_enc: encryptSocialToken(token, uid), active: true }, { onConflict: 'owner_uid,platform,external_id' }).select(accountFields).single();
      check(result.error); res.json(result.data);
    } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'Could not connect Telegram.' }); }
  });
  app.get('/api/social/accounts/youtube/start', (_req, res) => {
    try {
      if (!youtubeOAuthReady()) throw new Error('YouTube connector is not configured on the server. Set SOCIAL_YOUTUBE_CLIENT_ID, SOCIAL_YOUTUBE_CLIENT_SECRET and SOCIAL_YOUTUBE_REDIRECT_URI.');
      if (!socialEncryptionReady()) throw new Error('Server token encryption is not configured.');
      const state = signSocialState({ uid: owner(res), nonce: randomUUID(), expires: Date.now() + 600000 });
      res.json({ url: youtubeAuthUrl(state) });
    } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'Could not start the YouTube connection.' }); }
  });
  app.get('/api/social/accounts/linkedin/start', (_req, res) => {
    try {
      if (!linkedinOAuthReady()) throw new Error('LinkedIn connector is not configured on the server. Set SOCIAL_LINKEDIN_CLIENT_ID, SOCIAL_LINKEDIN_CLIENT_SECRET and SOCIAL_LINKEDIN_REDIRECT_URI in .env, then restart the server.');
      if (!socialEncryptionReady()) throw new Error('Server token encryption is not configured.');
      const state = signSocialState({ uid: owner(res), provider: 'linkedin', nonce: randomUUID(), expires: Date.now() + 600000 });
      res.json({ url: linkedinAuthUrl(state) });
    } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'Could not start the LinkedIn connection.' }); }
  });
  app.post('/api/social/accounts/discord', async (req, res) => {
    try {
      if (!socialEncryptionReady()) return res.status(503).json({ error: 'Server token encryption is not configured.' });
      const { url, guild_id, channel_id, ...verified } = await verifyDiscordWebhook(req.body?.webhook);
      const uid = owner(res);
      const result = await adminDb!.from('social_accounts').upsert({ ...verified, owner_uid: uid, platform: 'discord',
        name: typeof req.body?.name === 'string' && req.body.name.trim() ? text(req.body.name, 'Account name', 100) : verified.name,
        token_enc: encryptSocialToken(JSON.stringify({ url, guild_id, channel_id }), uid), active: true }, { onConflict: 'owner_uid,platform,external_id' }).select(accountFields).single();
      check(result.error); res.json(result.data);
    } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'Could not connect Discord.' }); }
  });
  app.delete('/api/social/accounts/:id', async (req, res) => {
    try {
      const id = safeId(req.params.id);
      const result = await adminDb!.from('social_accounts').update({ active: false }).eq('id', id).eq('owner_uid', owner(res)).select('id').single();
      check(result.error);
      // Keep receipts, cancel only work that has not been claimed.
      const cancelled = await adminDb!.from('social_deliveries').update({ status: 'cancelled', error: 'Account disconnected.' })
        .eq('account_id', id).eq('owner_uid', owner(res)).eq('status', 'queued');
      check(cancelled.error); res.json({ success: true });
    } catch { res.status(400).json({ error: 'Could not disconnect this account.' }); }
  });
  app.post('/api/social/folders', async (req, res) => {
    try {
      const name = text(req.body?.name, 'Folder name', 100);
      const ids = await ownedAccountIds(req.body?.account_ids || [], owner(res));
      const result = await adminDb!.from('social_folders').insert({ owner_uid: owner(res), name, account_ids: ids }).select('id,name,account_ids').single();
      check(result.error); res.json(result.data);
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not create folder.' }); }
  });
  app.put('/api/social/folders/:id', async (req, res) => {
    try {
      const ids = await ownedAccountIds(req.body?.account_ids || [], owner(res));
      const result = await adminDb!.from('social_folders').update({ account_ids: ids }).eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).select('id,name,account_ids').single();
      check(result.error); res.json(result.data);
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not update folder.' }); }
  });
  // Videos up to 2 GB are uploaded in parts of SOCIAL_UPLOAD_PART_BYTES:
  //  · cloud storage with CORS → the browser PUTs each part straight to the bucket (presigned links);
  //  · cloud storage without CORS, or this computer → the browser PUTs parts here and the server
  //    forwards them to the bucket or writes them to disk.
  app.post('/api/social/assets/upload', async (req, res) => {
    try {
      const name = text(req.body?.name, 'Video name', 200);
      if (req.body?.type !== 'video/mp4' || !/\.mp4$/i.test(name) || !Number.isInteger(req.body?.size) || req.body.size <= 0 || req.body.size > SOCIAL_MAX_VIDEO_BYTES) throw new Error('Upload an MP4 video up to 2 GB.');
      const uid = owner(res), id = randomUUID();
      const storagePath = `${uid}/${id}.mp4`;
      const folderId = req.body.folder_id == null ? null : safeId(req.body.folder_id);
      const parts = Math.ceil(req.body.size / SOCIAL_UPLOAD_PART_BYTES);
      const r2 = await loadR2Settings(adminDb, uid).catch(() => undefined);
      if (r2?.verifiedAt) {
        const uploadId = await createMultipartR2(r2, r2Key(storagePath));
        const asset = await adminDb!.from('social_assets').insert({ id, owner_uid: uid, name, size: req.body.size, folder_id: folderId, storage_path: storagePath, storage_backend: 'r2', storage_bucket: r2.bucket, upload_id: uploadId }).select(assetFields).single();
        check(asset.error);
        return res.json({ asset: asset.data, upload: { mode: r2.corsReady ? 'direct-parts' : 'server-parts', partSize: SOCIAL_UPLOAD_PART_BYTES, parts } });
      }
      if (localSocialStore) {
        const asset = await adminDb!.from('social_assets').insert({ id, owner_uid: uid, name, size: req.body.size, folder_id: folderId, storage_path: storagePath }).select(assetFields).single();
        check(asset.error);
        return res.json({ asset: asset.data, upload: { mode: 'server-parts', partSize: SOCIAL_UPLOAD_PART_BYTES, parts } });
      }
      if (req.body.size > 50 * 1024 * 1024) throw new Error('Videos over 50 MB need cloud video storage (Backblaze B2 or Cloudflare R2) or local storage. Connect it in Accounts → Video storage.');
      const bucket = await adminDb!.storage.getBucket('social-media');
      if (bucket.error || bucket.data.public) return res.status(503).json({ error: 'Create a private social-media storage bucket using the migration.' });
      const asset = await adminDb!.from('social_assets').insert({ id, owner_uid: uid, name, size: req.body.size, folder_id: folderId, storage_path: storagePath }).select(assetFields).single();
      check(asset.error);
      const signed = await adminDb!.storage.from('social-media').createSignedUploadUrl(storagePath);
      if (signed.error) throw new Error('Could not prepare video upload.');
      res.json({ asset: asset.data, upload: { mode: 'single', signedUrl: signed.data.signedUrl } });
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not prepare upload.' }); }
  });
  const pendingAsset = async (id: unknown, uid: string) => {
    const asset = await adminDb!.from('social_assets').select('*').eq('id', safeId(id)).eq('owner_uid', uid).eq('status', 'uploading').single();
    if (asset.error) throw new Error('This upload is no longer pending. Attach the video again.');
    return asset.data;
  };
  const partRange = (asset: any, partNumber: number) => {
    const parts = Math.ceil(asset.size / SOCIAL_UPLOAD_PART_BYTES);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > parts) throw new Error('Invalid upload part.');
    const start = (partNumber - 1) * SOCIAL_UPLOAD_PART_BYTES;
    return { start, length: Math.min(SOCIAL_UPLOAD_PART_BYTES, asset.size - start) };
  };
  // Presigned links for direct-to-bucket parts (only when the bucket allows this site via CORS).
  app.post('/api/social/assets/:id/part-urls', async (req, res) => {
    try {
      const asset = await pendingAsset(req.params.id, owner(res));
      const numbers = req.body?.parts;
      if (asset.storage_backend !== 'r2' || !asset.upload_id || !Array.isArray(numbers) || !numbers.length || numbers.length > 50) throw new Error('Invalid upload request.');
      numbers.forEach(n => partRange(asset, n));
      const settings = await r2SettingsFor(adminDb, owner(res), asset.storage_bucket);
      res.json({ urls: Object.fromEntries(await Promise.all(numbers.map(async (n: number) => [n, await presignPartR2(settings, r2Key(asset.storage_path), asset.upload_id, n, 3600)]))) });
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not prepare upload parts.' }); }
  });
  // One part through this server: written to disk, or forwarded to the bucket.
  app.put('/api/social/assets/:id/parts/:part', express.raw({ type: 'application/octet-stream', limit: SOCIAL_UPLOAD_PART_BYTES + 1024 }), async (req, res) => {
    try {
      const asset = await pendingAsset(req.params.id, owner(res));
      const partNumber = Number(req.params.part), { start, length } = partRange(asset, partNumber);
      if (!Buffer.isBuffer(req.body) || req.body.length !== length) throw new Error('Upload part has the wrong size. Try again.');
      if (partNumber === 1 && req.body.toString('ascii', 4, 8) !== 'ftyp') throw new Error('This file is not a valid MP4 video.');
      if (asset.storage_backend === 'r2') await uploadPartR2(await r2SettingsFor(adminDb, owner(res), asset.storage_bucket), r2Key(asset.storage_path), asset.upload_id, partNumber, req.body);
      else if (localSocialStore) localSocialStore.writeMediaPart(asset.storage_path, start, req.body);
      else throw new Error('Invalid upload request.');
      res.json({ success: true });
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Upload part failed. Try again.' }); }
  });
  // Cancel: free the partial upload so unfinished parts do not use storage.
  app.delete('/api/social/assets/:id/upload', async (req, res) => {
    try {
      const asset = await pendingAsset(req.params.id, owner(res));
      if (asset.storage_backend === 'r2' && asset.upload_id) await abortMultipartR2(await r2SettingsFor(adminDb, owner(res), asset.storage_bucket), r2Key(asset.storage_path), asset.upload_id);
      else if (localSocialStore) localSocialStore.removeMedia(asset.storage_path);
      await adminDb!.from('social_assets').delete().eq('id', asset.id).eq('owner_uid', owner(res)).eq('status', 'uploading');
      res.json({ success: true });
    } catch { res.json({ success: true }); }
  });
  app.post('/api/social/assets/:id/complete', async (req, res) => {
    try {
      const asset = await adminDb!.from('social_assets').select('*').eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).single();
      check(asset.error);
      if (asset.data.storage_backend === 'r2' && asset.data.upload_id) {
        // The bucket's own part list decides completeness; ETags never pass through the browser.
        const settings = await r2SettingsFor(adminDb, owner(res), asset.data.storage_bucket), key = r2Key(asset.data.storage_path);
        const parts = await listPartsR2(settings, key, asset.data.upload_id);
        const expected = Math.ceil(asset.data.size / SOCIAL_UPLOAD_PART_BYTES);
        if (parts.length !== expected || parts.some((p, i) => p.partNumber !== i + 1 || p.size !== partRange(asset.data, i + 1).length)) throw new Error('Some parts of the video did not finish uploading. Upload the video again.');
        await completeMultipartR2(settings, key, asset.data.upload_id, parts);
        await adminDb!.from('social_assets').update({ upload_id: null }).eq('id', asset.data.id).eq('owner_uid', owner(res));
      }
      const stored = asset.data.storage_backend === 'r2'
        ? await headR2(await r2SettingsFor(adminDb, owner(res), asset.data.storage_bucket), r2Key(asset.data.storage_path)).then(data => ({ data, error: data ? null : 'missing' }))
        : await adminDb!.storage.from('social-media').info(asset.data.storage_path);
      if (stored.error || !stored.data || stored.data.size !== asset.data.size || stored.data.contentType !== 'video/mp4') throw new Error('Upload incomplete or file metadata does not match. Upload the video again.');
      const result = await adminDb!.from('social_assets').update({ status: 'ready' }).eq('id', asset.data.id).eq('owner_uid', owner(res)).select(assetFields).single();
      check(result.error); res.json(result.data);
      // A new cloud upload may cross the free-plan clean-up point; check in the background.
      if (asset.data.storage_backend === 'r2') void enforceStorageQuota(adminDb, owner(res)).catch(() => undefined);
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not finish upload.' }); }
  });
  // Edit a video in the library: its name and folder (the file itself never changes).
  app.put('/api/social/assets/:id', async (req, res) => {
    try {
      const patch: Record<string, unknown> = {};
      if (req.body?.name !== undefined) {
        const name = text(req.body.name, 'Video name', 200);
        patch.name = /\.mp4$/i.test(name) ? name : `${name}.mp4`;
      }
      if (req.body?.folder_id !== undefined) {
        patch.folder_id = req.body.folder_id === null ? null : safeId(req.body.folder_id);
        if (patch.folder_id) { const f = await adminDb!.from('social_folders').select('id').eq('id', patch.folder_id).eq('owner_uid', owner(res)).single(); if (f.error) throw new Error('Folder not found.'); }
      }
      if (!Object.keys(patch).length) throw new Error('Nothing to change.');
      const result = await adminDb!.from('social_assets').update(patch).eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).eq('status', 'ready').select(assetFields).single();
      check(result.error); res.json(result.data);
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not update the video.' }); }
  });
  // A transcript (TXT/SRT/VTT/MD text) kept with the video: attach, read, replace/edit, remove.
  const readyAsset = async (req: any, res: any, fields: string) => {
    const r = await adminDb!.from('social_assets').select(fields).eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).eq('status', 'ready').single();
    check(r.error); return r.data;
  };
  app.get('/api/social/assets/:id/transcript', async (req, res) => {
    try { const a: any = await readyAsset(req, res, 'transcript,transcript_name'); res.json({ name: a.transcript_name || null, text: a.transcript || '' }); }
    catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not load the transcript.' }); }
  });
  app.put('/api/social/assets/:id/transcript', async (req, res) => {
    try {
      const body = typeof req.body?.text === 'string' ? req.body.text.replace(/\r\n/g, '\n') : '';
      if (!body.trim()) throw new Error('The transcript is empty. Add some text, or remove the transcript.');
      if (body.length > 60000) throw new Error('Transcript must be up to 60,000 characters.');
      const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 200) : 'transcript.txt';
      const result = await adminDb!.from('social_assets').update({ transcript: body, transcript_name: name }).eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).eq('status', 'ready').select(assetFields).single();
      check(result.error); res.json(result.data);
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not save the transcript.' }); }
  });
  app.delete('/api/social/assets/:id/transcript', async (req, res) => {
    try {
      const result = await adminDb!.from('social_assets').update({ transcript: null, transcript_name: null }).eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).eq('status', 'ready').select(assetFields).single();
      check(result.error); res.json(result.data);
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not remove the transcript.' }); }
  });
  // Delete a video from the library and from storage. Refused while a queued or sending post uses it;
  // drafts that use it are told (the client confirms first) and lose the video.
  app.delete('/api/social/assets/:id', async (req, res) => {
    try {
      const uid = owner(res), id = safeId(req.params.id);
      const asset = await adminDb!.from('social_assets').select('*').eq('id', id).eq('owner_uid', uid).single(); check(asset.error);
      const posts = await adminDb!.from('social_posts').select('id,state,title').eq('owner_uid', uid).eq('asset_id', id); check(posts.error);
      const postIds = (posts.data || []).map((p: any) => p.id);
      if (postIds.length) {
        const busyDeliveries = await adminDb!.from('social_deliveries').select('id,status').eq('owner_uid', uid).in('post_id', postIds); check(busyDeliveries.error);
        if ((busyDeliveries.data || []).some((d: any) => d.status === 'queued' || d.status === 'processing')) throw new Error('This video is used by a scheduled or sending post. Cancel those deliveries first, then delete the video.');
      }
      if (asset.data.storage_backend === 'r2') await deleteObjectCompletely(await r2SettingsFor(adminDb, uid, asset.data.storage_bucket), r2Key(asset.data.storage_path));
      else if (localSocialStore) localSocialStore.removeMedia(asset.data.storage_path);
      else await adminDb!.storage.from('social-media').remove([asset.data.storage_path]);
      for (const draft of (posts.data || []).filter((p: any) => p.state === 'draft')) await adminDb!.from('social_posts').update({ asset_id: null }).eq('id', draft.id).eq('owner_uid', uid);
      const removed = await adminDb!.from('social_assets').update({ status: 'expired' }).eq('id', id).eq('owner_uid', uid); check(removed.error);
      res.json({ success: true });
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not delete the video.' }); }
  });
  app.get('/api/social/assets/:id/preview', async (req, res) => {
    try {
      const asset = await adminDb!.from('social_assets').select('storage_path,storage_backend,storage_bucket').eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).eq('status', 'ready').single();
      check(asset.error);
      if (asset.data.storage_backend === 'r2') return res.json({ url: await presignR2(await r2SettingsFor(adminDb, owner(res), asset.data.storage_bucket), 'GET', r2Key(asset.data.storage_path), 600) });
      const result = await adminDb!.storage.from('social-media').createSignedUrl(asset.data.storage_path, 600);
      if (result.error) throw new Error('Could not prepare video preview.');
      res.json({ url: result.data.signedUrl });
    } catch { res.status(400).json({ error: 'Video preview is unavailable.' }); }
  });
  // Custom thumbnails: the browser sends a full-size image and a small Telegram copy (base64 JSON).
  app.post('/api/social/thumbnails', async (req, res) => {
    try { res.json(await saveThumbnail(adminDb, owner(res), req.body)); }
    catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not save the thumbnail.' }); }
  });
  app.get('/api/social/thumbnails/:id/preview', async (req, res) => {
    try { res.set('Cache-Control', 'no-store'); res.json({ url: await thumbnailPreview(adminDb, owner(res), safeId(req.params.id)) }); }
    catch { res.status(400).json({ error: 'Thumbnail preview is unavailable.' }); }
  });
  const save: RequestHandler = async (req, res) => {
    try {
      const draft = validateSocialDraft(req.body);
      await ownedAccountIds(draft.account_ids, owner(res));
      await ownedThumbnails(draft, owner(res));
      const payload = { ...draft, owner_uid: owner(res), updated_at: new Date().toISOString() };
      const query = req.params.id ? adminDb!.from('social_posts').update(payload).eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).eq('state', 'draft')
        : adminDb!.from('social_posts').insert(payload);
      const result = await query.select(postFields).single(); check(result.error); res.json(result.data);
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not save draft.' }); }
  };
  app.post('/api/social/posts', save);
  app.put('/api/social/posts/:id', save);
  app.put('/api/social/posts/:id/schedule', async (req, res) => {
    try {
      const p = await adminDb!.from('social_posts').select('*').eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).single(); check(p.error);
      const draft = validateSocialDraft({ ...p.data, title: req.body?.title, caption: req.body?.caption, youtube_tags: req.body?.youtube_tags === undefined ? p.data.youtube_tags : req.body.youtube_tags, youtube_made_for_kids: req.body?.youtube_made_for_kids === undefined ? p.data.youtube_made_for_kids : req.body.youtube_made_for_kids, asset_id: req.body?.asset_id, scheduled_at: req.body?.scheduled_at });
      const accounts = await adminDb!.from('social_accounts').select(accountFields).eq('owner_uid', owner(res)); check(accounts.error);
      validateSocialPublish(draft, accounts.data as any, Date.now(), await mediaLimits(draft.asset_id, owner(res)));
      const result = await adminDb!.rpc('social_edit_queued', { p_owner: owner(res), p_id: p.data.id, p_title: draft.title, p_caption: draft.caption, p_youtube_tags: draft.youtube_tags, p_youtube_made_for_kids: draft.youtube_made_for_kids, p_asset_id: draft.asset_id, p_scheduled_at: draft.scheduled_at });
      if (result.error) return res.status(409).json({ error: 'Post could not be edited. All its deliveries must still be queued. Refresh and check its status.' });
      res.json({ success: true });
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not update schedule.' }); }
  });
  app.post('/api/social/posts/:id/submit', async (req, res) => {
    try {
      if (!socialEncryptionReady()) throw new Error('Configure server token encryption first.');
      const beat = await adminDb!.from('social_worker_state').select('last_run_at').eq('id', 1).maybeSingle();
      if (beat.error || !beat.data || Date.now() - Date.parse(beat.data.last_run_at) > 180000) throw new Error('Scheduler is offline. Start the background worker before scheduling.');
      const p = await adminDb!.from('social_posts').select('*').eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).single(); check(p.error);
      if (p.data.state === 'submitted') return res.json({ success: true });
      const accounts = await adminDb!.from('social_accounts').select(accountFields).eq('owner_uid', owner(res)); check(accounts.error);
      validateSocialPublish(validateSocialDraft(p.data), accounts.data as any, Date.now(), await mediaLimits(p.data.asset_id, owner(res)));
      const result = await adminDb!.rpc('social_submit', { p_owner: owner(res), p_id: p.data.id });
      if (result.error) throw new Error('Could not schedule this draft. Check the accounts, video and future schedule time.');
      res.json({ success: true });
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : 'Could not schedule post.' }); }
  });
  app.post('/api/social/deliveries/:id/:action', async (req, res) => {
    try {
      const action = req.params.action;
      if (action !== 'retry' && action !== 'cancel') throw new Error('Invalid queue action.');
      const result = await adminDb!.from('social_deliveries').update(action === 'retry'
        ? { status: 'queued', scheduled_at: new Date().toISOString(), error: null }
        : { status: 'cancelled' }).eq('id', safeId(req.params.id)).eq('owner_uid', owner(res)).eq('status', action === 'retry' ? 'failed' : 'queued').select('id').single();
      check(result.error); res.json({ success: true });
    } catch { res.status(409).json({ error: 'Queue item changed. Refresh and try again. Only rejected posts can be retried; uncertain results need a channel check.' }); }
  });
}
/** Video size plus this server's Telegram limit, for the per-platform size check. */
async function mediaLimits(assetId: string | null, uid: string) {
  if (!assetId) return {};
  const asset = await adminDb!.from('social_assets').select('size').eq('id', assetId).eq('owner_uid', uid).single();
  return { assetSize: asset.error ? undefined : Number(asset.data.size), telegramMaxBytes: telegramMaxBytes() };
}
/** Every thumbnail a post refers to (main and per-account) must belong to the same owner. */
async function ownedThumbnails(draft: { thumbnail_id?: string | null; variants?: Record<string, { thumbnail_id?: string | null }> | null }, uid: string) {
  const ids = [...new Set([draft.thumbnail_id, ...Object.values(draft.variants || {}).map(v => v.thumbnail_id)].filter((v): v is string => !!v))];
  if (!ids.length) return;
  const result = await adminDb!.from('social_images').select('id').eq('owner_uid', uid).in('id', ids);
  if (result.error || result.data.length !== ids.length) throw new Error('A thumbnail is unavailable. Choose it again.');
}
async function ownedAccountIds(value: unknown, uid: string): Promise<string[]> {
  if (!Array.isArray(value) || value.length > 50 || value.some(v => !isSocialId(v))) throw new Error('Select valid connected accounts.');
  const ids = [...new Set<string>(value)];
  if (!ids.length) return ids;
  const result = await adminDb!.from('social_accounts').select('id').eq('owner_uid', uid).eq('active', true).in('id', ids);
  if (result.error || result.data.length !== ids.length) throw new Error('One or more accounts are unavailable.');
  return ids;
}
