import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import test from 'node:test';
import MetaAppSettings from '../components/MetaAppSettings';
import MetaAccountPicker from '../components/MetaAccountPicker';
import YouTubeTags from '../components/YouTubeTags';
import YouTubeAudience from '../components/YouTubeAudience';
import SocialCommandCenter from '../components/SocialCommandCenter';
import { emptySocialDraft } from '../services/socialMedia';
const account = { id: 'channel', platform: 'telegram' as const, name: 'Test channel', external_id: '-100', username: null, active: true };
const noop = () => {};
function render(time: string, postId?: string) {
  const draft = { ...emptySocialDraft(), title: 'Test video', caption: 'Test caption', account_ids: ['channel'], scheduled_at: time };
  return renderToStaticMarkup(<SocialCommandCenter data={{ accounts: [account], folders: [], assets: [], posts: [], deliveries: postId ? [{ id: 'delivery', post_id: postId, account_id: 'channel', status: 'queued', scheduled_at: time, attempts: 0, error: null, published_url: null, published_at: null }] : [], setup: { database: true, encryption: true, scheduler: true } }} draft={draft} busy="" progress={0} instruction="" onInstruction={noop} turns={[{ role: 'assistant', text: 'Plan ready', postId }]} onSend={noop} onFiles={noop} onReview={noop} onSchedule={noop} onSave={noop} onAccounts={noop} onEditor={noop} onQueue={noop} onRemoveVideo={noop} onVoice={noop} voice={false} voiceSupported={false} plan={{ ...draft, reply: 'Plan ready', action: 'schedule', blockers: [] }} />);
}
test('inline approval displays exact proposal and an enabled single approval action', () => {
  const html = render('2030-01-01T12:00:00Z');
  assert.match(html, /aria-label="Approve publishing plan"/);
  assert.match(html, /Test caption/);
  assert.match(html, /Channels: Test channel/);
  assert.match(html, /<button class="btn btn-primary"><svg[\s\S]*?Approve &amp; schedule/);
});
test('expired proposals disable approval and provide a time picker without needing another message', () => {
  const html = render('2020-01-01T12:00:00Z');
  assert.match(html, /This time has passed/);
  assert.match(html, /aria-label="Plan schedule time"/);
  assert.match(html, /<button class="btn btn-primary" disabled=""/);
});
test('chat receipt renders actual per-channel delivery status', () => {
  assert.match(render('2030-01-01T12:00:00Z', 'post'), /Test channel: queued/);
});


test('audience choices display the exact YouTube labels and selected radio', () => {
  for (const value of [true, false]) {
    const html = renderToStaticMarkup(<YouTubeAudience value={value} onChange={noop} />);
    assert.match(html, /Yes, it&#x27;s made for kids/);
    assert.match(html, /No, it&#x27;s not made for kids/);
    assert.equal((html.match(/checked=""/g) || []).length, 1);
  }
});


test('YouTube tags editor shows keyword phrases and AI generation', () => {
  const html = renderToStaticMarkup(<YouTubeTags value={['Hindi lesson', 'study tips']} onChange={noop} onGenerate={noop} />);
  assert.match(html, /aria-label="YouTube tags"/);
  assert.match(html, /Hindi lesson,study tips/);
  assert.match(html, /Generate tags with AI/);
  assert.match(html, /500/);
});


test('Meta account picker requires an explicit account selection before connecting', () => {
  const choices = { id: 'session', platform: 'instagram' as const, accounts: [{ external_id: '777', name: 'My Insta', username: 'myinsta' }] };
  const empty = renderToStaticMarkup(<MetaAccountPicker choices={choices} selected={[]} onSelect={noop} onSave={noop} busy={false} />);
  assert.match(empty, /Business\/Creator/); assert.match(empty, /@myinsta/);
  assert.match(empty, /<button[^>]*disabled=""/);
  const selected = renderToStaticMarkup(<MetaAccountPicker choices={choices} selected={['777']} onSelect={noop} onSave={noop} busy={false} />);
  assert.match(selected, /checked=""/); assert.doesNotMatch(selected, /<button[^>]*disabled/);
});


test('Meta setup uses an empty, masked, non-autofill secret field for an already-saved secret and supports save-and-connect', () => {
  const html = renderToStaticMarkup(<MetaAppSettings settings={{ ready: true, appId: '123', secretSaved: true, redirect: '', graphVersion: 'v27.0', loginConfigId: '' }} callbackUrl="https://app.example/api/social/accounts/meta/callback" busy={false} onSave={noop} connectPlatform="instagram" />);
  assert.match(html, /Meta App ID/); assert.doesNotMatch(html, /type="password"/);
  assert.match(html, /-webkit-text-security:disc/); assert.match(html, /name="meta-app-secret-input"[^>]*value=""/);
  assert.match(html, /Saved securely/); assert.match(html, /Save &amp; connect Instagram/);
  assert.match(html, /value="https:\/\/app.example\/api\/social\/accounts\/meta\/callback"/);
  assert.doesNotMatch(html, /\.env/);
});
