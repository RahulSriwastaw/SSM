import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

try { process.loadEnvFile(); } catch {}
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || major === 22 && minor < 16) throw new Error('Local social testing requires Node.js 22.16+; Node.js 24 is recommended.');
const envPath = new URL('../.env', import.meta.url);
let env = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const set = (name, value) => {
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  env = pattern.test(env) ? env.replace(pattern, `${name}=${value}`) : `${env.trimEnd()}\n${name}=${value}\n`;
};
if (!process.env.SOCIAL_TOKEN_KEY) set('SOCIAL_TOKEN_KEY', randomBytes(32).toString('hex'));
else if (!/^[a-f0-9]{64}$/i.test(process.env.SOCIAL_TOKEN_KEY)) throw new Error('Existing SOCIAL_TOKEN_KEY is invalid. Correct it without replacing saved credentials.');
set('SOCIAL_STORAGE_DRIVER', 'local');
set('SOCIAL_WORKER_ENABLED', 'true');
fs.writeFileSync(envPath, env, { mode: 0o600 });
console.log('Local social storage, encryption and scheduler configured. Restart the app; tables are created automatically. Supabase settings are unchanged.');
if (!process.env.SOCIAL_YOUTUBE_CLIENT_ID || !process.env.SOCIAL_YOUTUBE_CLIENT_SECRET || !process.env.SOCIAL_YOUTUBE_REDIRECT_URI) {
  console.log('YouTube connector not configured: set SOCIAL_YOUTUBE_CLIENT_ID, SOCIAL_YOUTUBE_CLIENT_SECRET and SOCIAL_YOUTUBE_REDIRECT_URI in .env to enable it. See SOCIAL_MEDIA_MANAGER.md.');
}

console.log('Facebook/Instagram: open Accounts > Meta app setup to save the app credentials securely, then connect multiple Pages and Instagram accounts.');
