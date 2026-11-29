import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalSocialStore } from '../backend/socialLocalStore';
import { encryptSocialToken } from '../backend/socialCrypto';
import { runSocialWorker } from '../backend/socialWorker';
import { contentFor, emptySocialDraft, sanitizeSocialPlan, sanitizeSocialVariants, socialPlanPrompt, socialVariantsPrompt, staggerSchedule, validateSocialDraft, validateSocialPublish, type SocialAccount } from '../services/socialMedia';

process.env.SOCIAL_TOKEN_KEY = 'ab'.repeat(32);
const [A, B, C] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const accounts: SocialAccount[] = [
  { id: A, platform: 'youtube', name: 'Exam Akhada', external_id: 'UC1', username: 'akhada', active: true },
  { id: B, platform: 'facebook', name: 'Gyan Ganga', external_id: '1', username: null, active: true },
  { id: C, platform: 'telegram', name: 'Daily Quiz', external_id: '-1001', username: null, active: true },
];
const base = { ...emptySocialDraft(), title: 'UPTET 2026 Notification', caption: 'Shared caption #UPTET', asset_id: A, account_ids: [A, B, C], youtube_made_for_kids: false, youtube_tags: ['uptet'] };

test('each account can have its own title, caption, tags and time; others fall back to the shared content', () => {
  const draft = validateSocialDraft({ ...base, variants: { [A]: { title: 'UPTET 2026 Notification Out | Exam Date', youtube_tags: ['uptet 2026', 'uptet exam date'], scheduled_at: '2030-01-01T10:00:00+05:30' }, [B]: { caption: 'FB version' }, '44444444-4444-4444-8444-444444444444': { title: 'dropped' } } });
  assert.deepEqual(Object.keys(draft.variants!).sort(), [A, B].sort(), 'versions for unselected accounts are dropped');
  assert.equal(contentFor(draft, A).title, 'UPTET 2026 Notification Out | Exam Date');
  assert.equal(contentFor(draft, A).caption, 'Shared caption #UPTET');
  assert.deepEqual(contentFor(draft, A).youtube_tags, ['uptet 2026', 'uptet exam date']);
  assert.equal(contentFor(draft, A).scheduled_at, '2030-01-01T04:30:00.000Z');
  assert.equal(contentFor(draft, B).caption, 'FB version');
  assert.equal(contentFor(draft, C).custom, false);
  assert.throws(() => validateSocialDraft({ ...base, variants: { [A]: { scheduled_at: '2030-01-01T10:00' } } }), /timezone/);
});

test('publishing checks each account against its own version, naming the account', () => {
  assert.doesNotThrow(() => validateSocialPublish({ ...base, variants: { [B]: { caption: 'x'.repeat(3000) } } }, accounts, Date.parse('2026-01-01')));
  assert.throws(() => validateSocialPublish({ ...base, variants: { [A]: { title: 'y'.repeat(120) } } }, accounts, Date.parse('2026-01-01')), /100 characters/);
  assert.throws(() => validateSocialPublish({ ...base, variants: { [C]: { caption: 'z'.repeat(1100) } } }, accounts, Date.parse('2026-01-01')), /1,024/);
  assert.throws(() => validateSocialPublish({ ...base, variants: { [B]: { scheduled_at: '2020-01-01T00:00:00.000Z' } } }, accounts, Date.parse('2026-01-01')), /future schedule time for Gyan Ganga/);
  // A long shared title is fine when YouTube has its own short one.
  assert.doesNotThrow(() => validateSocialPublish({ ...base, title: 't'.repeat(150), variants: { [A]: { title: 'Short YouTube title' } } }, accounts, Date.parse('2026-01-01')));
});

test('stagger spreads accounts by the requested gap', () => {
  assert.deepEqual(staggerSchedule([A, B, C], '2030-01-01T10:00:00.000Z', 10), { [A]: '2030-01-01T10:00:00.000Z', [B]: '2030-01-01T10:10:00.000Z', [C]: '2030-01-01T10:20:00.000Z' });
});

test('AI versions are kept only for the batch, trimmed to each platform, with tags only for YouTube', () => {
  const raw = { variants: { [A]: { title: 'a'.repeat(140), caption: 'YT desc', youtube_tags: ['#UPTET 2026', 'uptet'] }, [B]: { title: 'FB title', caption: 'f'.repeat(5000), youtube_tags: ['nope'] }, [C]: { title: '', caption: '' }, other: { title: 'x' } } };
  const out = sanitizeSocialVariants(raw, accounts, true);
  assert.equal(out[A].title!.length, 100); assert.deepEqual(out[A].youtube_tags, ['UPTET 2026', 'uptet']);
  assert.equal(out[B].caption!.length, 4096); assert.equal(out[B].youtube_tags, undefined);
  assert.equal(out[C], undefined); assert.equal(Object.keys(out).length, 2);
  const prompt = socialVariantsPrompt(base, accounts.slice(0, 2), accounts, 'alag alag likho');
  assert.match(prompt, /caption_limit/); assert.match(prompt, /Exam Akhada/); assert.doesNotMatch(prompt, /Daily Quiz/);
});

test('plan understands "alag alag" and gaps, and keeps existing versions out of the main prompt', () => {
  const plan = sanitizeSocialPlan({ per_account: true, stagger_minutes: 10, account_ids: [A, B] }, { ...base, variants: { [A]: { title: 'kept' }, [C]: { title: 'dropped' } } }, accounts);
  assert.equal(plan.per_account, true); assert.equal(plan.stagger_minutes, 10);
  assert.deepEqual(Object.keys(plan.variants!), [A]);
  assert.equal(sanitizeSocialPlan({ stagger_minutes: -5 }, base, accounts).stagger_minutes, null);
  const prompt = socialPlanPrompt('har account ke liye alag', { ...base, variants: { [A]: { caption: 'SECRET-LONG-VARIANT' } } }, accounts, '2026-11-29T10:00:00Z', 'Asia/Kolkata');
  assert.doesNotMatch(prompt, /SECRET-LONG-VARIANT/); assert.match(prompt, /"per_account_versions":1/);
});

test('scheduling uses each account time, and the worker sends each account its own caption', async () => {
  const db = new LocalSocialStore(fs.mkdtempSync(path.join(os.tmpdir(), 'social-variants-')));
  try {
    const add = async (external_id: string) => (await db.from('social_accounts').insert({ owner_uid: 'alice', platform: 'telegram', external_id, name: external_id, active: true, token_enc: encryptSocialToken('1:' + 'a'.repeat(30), 'alice') }).select('*').single()).data;
    const [one, two] = [await add('-1001'), await add('-1002')];
    const soon = new Date(Date.now() - 1000).toISOString(), later = '2030-06-01T10:00:00.000Z';
    const post = (await db.from('social_posts').insert({ ...emptySocialDraft(), owner_uid: 'alice', title: 'Shared', caption: 'Shared caption', account_ids: [one.id, two.id], variants: { [one.id]: { caption: 'Caption for channel one' }, [two.id]: { caption: 'Caption for channel two', scheduled_at: later } } }).select('*').single()).data;
    assert.equal((await db.rpc('social_submit', { p_owner: 'alice', p_id: post.id })).error, null);
    const deliveries = (await db.from('social_deliveries').select('*')).data;
    assert.equal(deliveries.find((d: any) => d.account_id === two.id).scheduled_at, later);
    assert.ok(Date.parse(deliveries.find((d: any) => d.account_id === one.id).scheduled_at) <= Date.now() + 1000);
    void soon;
    const sent: string[] = [];
    const result = await runSocialWorker(db, (async (_t: string, _m: string, body: any) => { sent.push(`${body.chat_id}:${body.text}`); return { message_id: 3 }; }) as any, async () => ({ status: 'approved' } as any));
    assert.equal(result.status, 'published');
    assert.deepEqual(sent, ['-1001:Caption for channel one'], 'only the due account is sent, with its own caption');
  } finally { db.close(); }
});
