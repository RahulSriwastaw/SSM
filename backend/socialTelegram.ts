import { PLATFORM_VIDEO_LIMITS, TELEGRAM_LOCAL_SERVER_MAX_BYTES } from '../services/socialMedia.js';

export class TelegramFailure extends Error {
  constructor(message: string, public uncertain = false) { super(message); }
}
/** SOCIAL_TELEGRAM_API_URL points at a self-hosted Telegram Bot API server (raises the upload limit to 2000 MB). */
export function telegramApiBase() {
  const value = process.env.SOCIAL_TELEGRAM_API_URL?.trim();
  if (!value) return 'https://api.telegram.org';
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('SOCIAL_TELEGRAM_API_URL must be an http(s) address.');
  return url.origin;
}
export const telegramMaxBytes = () => process.env.SOCIAL_TELEGRAM_API_URL?.trim() ? TELEGRAM_LOCAL_SERVER_MAX_BYTES : PLATFORM_VIDEO_LIMITS.telegram;

export async function telegramCall(token: string, method: string, body: object, fetcher: typeof fetch = fetch): Promise<any> {
  let response: Response;
  try {
    response = await fetcher(`${telegramApiBase()}/bot${token}/${method}`, {
      // Large video uploads to a local Bot API server can take many minutes.
      method: 'POST', ...(body instanceof FormData ? { body } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(body instanceof FormData ? 1800000 : 25000),
    });
  } catch { throw new TelegramFailure('Telegram connection interrupted. Check the channel before reposting.', true); }
  let result: any;
  try { result = await response.json(); }
  catch { throw new TelegramFailure('Telegram returned an unreadable result. Check the channel before reposting.', true); }
  if (!response.ok || !result.ok) {
    // Only a structured API rejection is safe to retry manually. A proxy 5xx is ambiguous.
    if (result.ok !== false || response.status >= 500) throw new TelegramFailure('Telegram result is uncertain. Check the channel before reposting.', true);
    const known: Record<number, string> = { 400: 'Telegram rejected this post. Check the video, caption and channel.', 401: 'Bot token expired or invalid. Reconnect this channel.', 403: 'Bot cannot post here. Restore channel posting rights and reconnect.', 429: 'Telegram rate limit reached. Wait before retrying.' };
    throw new TelegramFailure(known[result.error_code] || 'Telegram rejected the request. Check the bot and channel permissions.');
  }
  return result.result;
}
export async function verifyTelegramChannel(token: string, channel: string) {
  const bot = await telegramCall(token, 'getMe', {});
  const chat = await telegramCall(token, 'getChat', { chat_id: channel });
  if (chat.type !== 'channel') throw new Error('Choose a Telegram channel. Groups and personal chats are not supported in this version.');
  const member = await telegramCall(token, 'getChatMember', { chat_id: chat.id, user_id: bot.id });
  if (member.status !== 'creator' && !(member.status === 'administrator' && member.can_post_messages)) throw new Error('Make the bot a channel admin with permission to post messages.');
  return { external_id: String(chat.id), username: typeof chat.username === 'string' ? chat.username : null, name: String(chat.title || channel) };
}
