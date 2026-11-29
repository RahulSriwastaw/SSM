import { randomUUID } from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { socialEncryptionReady } from './socialCrypto.js';
import { bucketUsage, enforceStorageQuota, lastSharedCleanup, quotaOf, validateQuota } from './socialStorageQuota.js';
import { applyR2Cors, deleteR2, headR2, loadOwnR2Settings, loadR2Settings, presignR2, publicR2Settings, r2CorsRules, R2Failure, saveR2Settings, sharedStorageSettings, validateR2Settings, verifyR2 } from './socialR2.js';

const owner = (res: any) => res.locals.user.uid as string;
const TEST_KEY = /^_textextract-check\/[0-9a-f-]{36}\.txt$/;
// The browser sends its own address; R2's CORS rule must name exactly this origin.
function siteOrigin(value: unknown) {
  try { const url = new URL(String(value)); if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin; } catch { /* invalid */ }
  throw new R2Failure('Could not detect this website address. Refresh the page and try again.');
}
const fail = (res: any, e: unknown, fallback: string) => res.status(400).json({ error: e instanceof R2Failure ? e.message : fallback });

// With shared storage (server environment) users cannot change, test, clean or remove it.
const SHARED = 'Video storage is set up on the server for everyone. Ask the administrator to change it.';
const notShared = () => { if (sharedStorageSettings()) throw new R2Failure(SHARED); };

export function registerR2Routes(app: Express, auth: RequestHandler[], db: any, verify = verifyR2, setCors = applyR2Cors, head = headR2) {
  app.get('/api/social/storage/r2', ...auth, async (req, res) => {
    try {
      if (!db) throw new R2Failure('Social storage is not configured.');
      res.set('Cache-Control', 'no-store');
      res.json({ ...publicR2Settings(await loadR2Settings(db, owner(res))), corsRules: r2CorsRules(siteOrigin(req.query.origin)) });
    } catch (e) { fail(res, e, 'Could not load storage settings.'); }
  });
  app.put('/api/social/storage/r2', ...auth, async (req, res) => {
    try {
      notShared();
      if (!db || !socialEncryptionReady()) throw new R2Failure('Secure storage is not ready. Run the social setup first.');
      const origin = siteOrigin(req.body?.origin), uid = owner(res);
      const settings = validateR2Settings(req.body, await loadOwnR2Settings(db, uid));
      await verify(settings);
      const corsAuto = await setCors(settings, origin);
      // Until the browser test proves CORS works, uploads go through the server relay.
      const saved = { ...settings, verifiedAt: new Date().toISOString(), corsReady: false };
      await saveR2Settings(db, uid, saved);
      res.set('Cache-Control', 'no-store');
      res.json({ ...publicR2Settings(saved), corsAuto, corsRules: r2CorsRules(origin) });
    } catch (e) { fail(res, e, 'Could not connect cloud storage.'); }
  });
  app.post('/api/social/storage/r2/browser-test', ...auth, async (_req, res) => {
    try {
      notShared();
      const settings = await loadR2Settings(db, owner(res));
      if (!settings?.verifiedAt) throw new R2Failure('Save the storage settings first.');
      const key = `_textextract-check/${randomUUID()}.txt`;
      res.set('Cache-Control', 'no-store');
      res.json({ key, url: await presignR2(settings, 'PUT', key, 300) });
    } catch (e) { fail(res, e, 'Could not start the browser upload test.'); }
  });
  app.post('/api/social/storage/r2/browser-test/complete', ...auth, async (req, res) => {
    try {
      notShared();
      const uid = owner(res), settings = await loadR2Settings(db, uid), key = req.body?.key;
      if (!settings?.verifiedAt) throw new R2Failure('Save the storage settings first.');
      if (typeof key !== 'string' || !TEST_KEY.test(key)) throw new R2Failure('Invalid test file.');
      if (!await head(settings, key)) throw new R2Failure('The direct browser upload did not reach the bucket. Uploads still work through this app.');
      await deleteR2(settings, key).catch(() => undefined);
      await saveR2Settings(db, uid, { ...settings, corsReady: true });
      res.json(publicR2Settings({ ...settings, corsReady: true }));
    } catch (e) { fail(res, e, 'Could not finish the browser upload test.'); }
  });
  // Free-plan protection: usage, clean-up settings and a manual clean-up.
  app.get('/api/social/storage/r2/usage', ...auth, async (_req, res) => {
    try {
      const settings = await loadR2Settings(db, owner(res)) as any;
      if (!settings?.verifiedAt) throw new R2Failure('Cloud storage is not connected.');
      const { bytes, objects } = await bucketUsage(settings);
      const quota = quotaOf(settings);
      res.set('Cache-Control', 'no-store');
      res.json({ usedBytes: bytes, objects, quota, shared: !!settings.shared, lastCleanup: (settings.shared ? lastSharedCleanup() : settings.lastCleanup) || null });
    } catch (e) { fail(res, e, 'Could not read storage usage.'); }
  });
  app.put('/api/social/storage/r2/quota', ...auth, async (req, res) => {
    try {
      notShared();
      const uid = owner(res), settings = await loadR2Settings(db, uid);
      if (!settings?.verifiedAt) throw new R2Failure('Cloud storage is not connected.');
      let quota;
      try { quota = validateQuota(req.body); } catch (e) { throw new R2Failure(e instanceof Error ? e.message : 'Invalid clean-up settings.'); }
      await saveR2Settings(db, uid, { ...settings, quota } as any);
      res.json({ quota });
    } catch (e) { fail(res, e, 'Could not save clean-up settings.'); }
  });
  app.post('/api/social/storage/r2/cleanup', ...auth, async (req, res) => {
    try {
      notShared();
      const report = await enforceStorageQuota(db, owner(res), { force: req.body?.force === true });
      if (!report) throw new R2Failure('Cloud storage is not connected.');
      res.json(report);
    } catch (e) { fail(res, e, 'Clean-up failed. Try again.'); }
  });
  app.delete('/api/social/storage/r2', ...auth, async (_req, res) => {
    try {
      notShared();
      const result = await db.from('social_r2_configs').delete().eq('owner_uid', owner(res));
      if (result.error) throw new Error();
      res.json(publicR2Settings(undefined));
    } catch (e) { res.status(400).json({ error: e instanceof R2Failure ? e.message : 'Could not disconnect cloud storage. Try again.' }); }
  });
}
