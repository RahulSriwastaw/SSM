export class DiscordFailure extends Error {
  constructor(message: string, public uncertain = false) { super(message); }
}
const WEBHOOK = /^https:\/\/(?:canary\.|ptb\.)?(?:discord\.com|discordapp\.com)\/api\/webhooks\/(\d{15,25})\/([A-Za-z0-9_-]{30,120})$/;

// Normalizes a webhook URL; anything else (other hosts, query strings, threads) is rejected.
export function parseDiscordWebhook(input: unknown) {
  const value = typeof input === 'string' ? input.trim() : '';
  const match = WEBHOOK.exec(value);
  if (!match) throw new DiscordFailure('Paste a Discord webhook URL: Server Settings → Integrations → Webhooks → Copy Webhook URL.');
  return { id: match[1], url: `https://discord.com/api/webhooks/${match[1]}/${match[2]}` };
}

// Token-bearing webhook URLs and provider bodies must never reach the browser or logs.
async function call(url: string, init: RequestInit, fetcher: typeof fetch, couldPublish: boolean) {
  let response: Response;
  try { response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(init.body instanceof FormData ? 90000 : 20000) }); }
  catch { throw new DiscordFailure('Discord connection interrupted. Check the channel before reposting.', couldPublish); }
  let result: any = null;
  try { result = await response.json(); } catch { if (response.ok) throw new DiscordFailure('Discord returned an unreadable result. Check the channel before reposting.', couldPublish); }
  if (!response.ok) {
    if (response.status === 401 || response.status === 404) throw new DiscordFailure('This Discord webhook was deleted or is invalid. Create a new webhook and reconnect.');
    if (response.status === 413 || result?.code === 40005) throw new DiscordFailure('Discord rejected the video as too large. Most servers accept files up to 10 MB.');
    if (response.status === 429) throw new DiscordFailure('Discord rate limit reached. Wait before retrying.');
    if (response.status >= 500) throw new DiscordFailure('Discord result is uncertain. Check the channel before reposting.', couldPublish);
    throw new DiscordFailure('Discord rejected this post. Check the message length and file.');
  }
  return result;
}

export async function verifyDiscordWebhook(input: unknown, fetcher: typeof fetch = fetch) {
  const { id, url } = parseDiscordWebhook(input);
  const info = await call(url, { method: 'GET' }, fetcher, false);
  if (info?.id !== id || typeof info.channel_id !== 'string') throw new DiscordFailure('Discord did not confirm this webhook. Copy the webhook URL again.');
  return { url, external_id: id, name: String(info.name || 'Discord channel').slice(0, 100), username: null, guild_id: typeof info.guild_id === 'string' ? info.guild_id : null, channel_id: info.channel_id as string };
}

export async function publishDiscordPost(credential: { url: string; guild_id?: string | null; channel_id?: string }, post: { caption: string; bytes?: Buffer }, fetcher: typeof fetch = fetch) {
  const { url } = parseDiscordWebhook(credential.url);
  const content = post.caption.slice(0, 2000);
  // Mentions in captions are never pinged; this is a broadcast, not a chat.
  const payload = { content, allowed_mentions: { parse: [] as string[] } };
  let init: RequestInit;
  if (post.bytes) {
    const form = new FormData();
    form.set('payload_json', JSON.stringify(payload));
    form.set('files[0]', new Blob([new Uint8Array(post.bytes)], { type: 'video/mp4' }), 'video.mp4');
    init = { method: 'POST', body: form };
  } else {
    if (!content) throw new DiscordFailure('Add a caption or a video for Discord.');
    init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
  }
  const result = await call(`${url}?wait=true`, init, fetcher, true);
  if (typeof result?.id !== 'string' || !/^\d+$/.test(result.id)) throw new DiscordFailure('Discord publish receipt is incomplete. Check the channel before reposting.', true);
  const channel = typeof result.channel_id === 'string' ? result.channel_id : credential.channel_id;
  return { id: result.id as string, url: credential.guild_id && channel ? `https://discord.com/channels/${credential.guild_id}/${channel}/${result.id}` : null };
}
