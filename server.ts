import express from "express";
import path from "path";
import { createServer } from 'node:http';

try {
  process.loadEnvFile();
} catch (e) {}

import apiApp from "./api/index.js";
import { runSocialWorker } from './backend/socialWorker.js';
import { localSocialMode, socialDb } from './backend/socialStore.js';
import { runStorageCleanup } from './backend/socialStorageQuota.js';
import { prepareSharedStorage } from './backend/socialR2.js';

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const PORT = process.env.PORT ? Number(process.env.PORT) : 3001;

  // Uptime check for the host and for keep-awake pings (Render free sleeps after 15 idle minutes).
  app.get('/healthz', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json({ ok: true, time: new Date().toISOString() }); });

  // API routes FIRST
  app.use(apiApp);

  // Static uploads serving for cropped figures
  const uploadsPath = path.join(process.cwd(), 'uploads');
  app.use('/uploads', express.static(uploadsPath));

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { server: httpServer } },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
  // Shared video storage from the environment: check the bucket and allow this site to upload to it.
  prepareSharedStorage().then(info => {
    if (info) console.log(`[social] Shared ${info.provider} storage "${info.bucket}" ready · direct browser upload ${info.directUpload ? `on for ${info.origins.join(', ')}` : 'off (uploads go through the server; set SOCIAL_STORAGE_CORS_ORIGINS)'}`);
  }).catch(e => console.warn(`[social] Shared storage is not usable: ${e instanceof Error ? e.message : 'check SOCIAL_STORAGE_* settings'}`));
  if (process.env.SOCIAL_WORKER_ENABLED === 'true' || localSocialMode && process.env.SOCIAL_WORKER_ENABLED !== 'false') {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try { await runSocialWorker(); }
      catch { console.warn('[social] Worker unavailable. Check database migration and configuration.'); }
      finally { running = false; }
    };
    void tick();
    setInterval(() => void tick(), 30000).unref();
    // Keep cloud video storage inside its free limit (see backend/socialStorageQuota.ts).
    let cleaning = false;
    const cleanup = async () => {
      if (cleaning || !socialDb) return;
      cleaning = true;
      try { await runStorageCleanup(socialDb); } catch { console.warn('[social] Storage clean-up skipped.'); } finally { cleaning = false; }
    };
    setTimeout(() => void cleanup(), 60000).unref();
    setInterval(() => void cleanup(), 30 * 60000).unref();
  }
}

startServer();
