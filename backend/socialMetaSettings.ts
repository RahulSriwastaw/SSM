import { decryptSocialToken, encryptSocialToken } from './socialCrypto.js';
import { MetaFailure, verifyMetaApp, type MetaSettings } from './socialMeta.js';

export async function loadMetaSettings(db: any, uid: string): Promise<MetaSettings | undefined> {
  if (!db) throw new MetaFailure('Social account storage is not configured.');
  const result = await db.from('social_meta_configs').select('payload_enc').eq('owner_uid', uid).maybeSingle();
  if (result.error) throw new MetaFailure('Could not load Meta settings. Check social database setup.');
  if (!result.data) return undefined;
  return JSON.parse(decryptSocialToken(result.data.payload_enc, uid)) as MetaSettings;
}
// Catch the common mix-ups before calling Meta: an Instagram account ID in place of the App ID,
// or a user/Page access token (EAA..., IGAA...) in place of the 32-character App Secret.
export function metaCredentialProblem(appId: string, secret: string): string | null {
  if (/^17841\d{10,}$/.test(appId)) return 'This looks like an Instagram account ID (starts with 17841), not a Meta App ID. Open developers.facebook.com/apps → your app → App settings → Basic and copy the App ID shown there.';
  if (/^(EAA|IGA|IGQ)/.test(secret) || secret.length > 64) return `The App Secret field contains ${secret.length} characters, which looks like an access token, not an App Secret (your browser may have auto-filled a saved token). `
    + 'Clear the field, open developers.facebook.com/apps → your app → App settings → Basic, click Show next to App Secret, and paste that 32-character value.';
  return null;
}
export function validateMetaSettings(input: any, previous?: MetaSettings): MetaSettings {
  if (input?.secret !== undefined && (typeof input.secret !== 'string' || input.secret.length > 512)) throw new MetaFailure('App Secret must be text, up to 512 characters.');
  const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max ? value.trim() : '';
  const appId = text(input?.appId, 40), secret = text(input?.secret, 512) || previous?.secret || '';
  const graphVersion = text(input?.graphVersion, 10) || 'v27.0', loginConfigId = text(input?.loginConfigId, 40);
  if (!/^\d+$/.test(appId)) throw new MetaFailure('Enter your numeric Meta App ID.');
  if (!secret) throw new MetaFailure('Enter the Meta App Secret once to save the setup.');
  const problem = metaCredentialProblem(appId, secret);
  if (problem) throw new MetaFailure(problem);
  if (previous && previous.appId !== appId && !text(input?.secret, 512)) throw new MetaFailure('Enter the App Secret for the new Meta App ID.');
  if (!/^v\d+\.0$/.test(graphVersion)) throw new MetaFailure('Enter a Graph API version such as v27.0.');
  if (loginConfigId && !/^\d+$/.test(loginConfigId)) throw new MetaFailure('Login configuration ID must be numeric.');
  let redirect: URL;
  try { redirect = new URL(text(input?.redirect, 2000)); } catch { throw new MetaFailure('Enter the callback URL shown in Meta setup.'); }
  if (redirect.protocol !== 'https:' && !(redirect.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(redirect.hostname))) throw new MetaFailure('Callback must use HTTPS, or HTTP on localhost for development.');
  if (redirect.username || redirect.password || redirect.hash || redirect.search || redirect.pathname !== '/api/social/accounts/meta/callback') throw new MetaFailure('Callback URL must end with /api/social/accounts/meta/callback and have no query or fragment.');
  return { appId, secret, redirect: redirect.href, graphVersion, loginConfigId };
}
export async function saveMetaSettings(db: any, uid: string, input: unknown, verify = verifyMetaApp) {
  const previous = await loadMetaSettings(db, uid);
  const validated = validateMetaSettings(input, previous);
  const app = await verify(validated);
  const settings = { ...validated, appName: app.name, verifiedAt: new Date().toISOString() };
  const result = await db.from('social_meta_configs').upsert({ id: uid, owner_uid: uid, payload_enc: encryptSocialToken(JSON.stringify(settings), uid), updated_at: new Date().toISOString() }, { onConflict: 'owner_uid' }).select('id').single();
  if (result.error) throw new MetaFailure('Could not save Meta settings. Check social database setup.');
  return settings;
}
export function publicMetaSettings(settings: MetaSettings | undefined) {
  return { appName: settings?.appName || '', verifiedAt: settings?.verifiedAt || null, ready: !!settings, appId: settings?.appId || '', secretSaved: !!settings?.secret, redirect: settings?.redirect || '', graphVersion: settings?.graphVersion || 'v27.0', loginConfigId: settings?.loginConfigId || '' };
}
