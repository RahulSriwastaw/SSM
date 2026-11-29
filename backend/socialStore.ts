import path from 'node:path';
import { adminDb } from './db.js';
import { LocalSocialStore } from './socialLocalStore.js';

export const localSocialMode = process.env.SOCIAL_STORAGE_DRIVER === 'local' || (!process.env.SOCIAL_STORAGE_DRIVER && process.env.NODE_ENV !== 'production' && !process.env.VERCEL);
if (localSocialMode && process.env.VERCEL) throw new Error('Local social storage needs a persistent disk. Use the hosted storage driver on serverless.');
export const localSocialStore = localSocialMode ? new LocalSocialStore(path.join(process.cwd(), '.social-data')) : null;
export const socialDb: any = localSocialStore || adminDb;
