import test from 'node:test';
import assert from 'node:assert/strict';
import { pageChatPresets, type PagePresetContext } from '../services/pageChatPresets';
import { pageChatPrompt } from '../services/pageChat';

const context = (overrides: Partial<PagePresetContext> = {}): PagePresetContext =>
  ({ questionCount: 7, withoutSolution: [], hasSource: true, ...overrides });
const byId = (presets: ReturnType<typeof pageChatPresets>, id: string) => presets.find(preset => preset.id === id);

test('a page with its scan offers the common corrections, the first row having the most used ones', () => {
  const presets = pageChatPresets(context());
  assert.deepEqual(presets.filter(p => !p.more).map(p => p.id), ['skipped', 'options', 'answer', 'passage', 'solutions']);
  for (const id of ['skipped', 'options', 'answer', 'passage', 'passage-language', 'solutions', 'incomplete', 'symbols', 'language', 'numbers', 'duplicates', 'math', 'count', 'figures']) {
    assert.ok(byId(presets, id), id);
  }
  assert.equal(new Set(presets.map(p => p.id)).size, presets.length, 'ids are unique');
  for (const preset of presets) {
    assert.ok(preset.label.length > 0 && preset.label.length <= 24, `${preset.id}: short label`);
    assert.ok(preset.message.length > 40 && preset.message.length <= 520, `${preset.id}: a message that fits the box (${preset.message.length})`);
  }
});

test('the skipped-questions message uses the real count of the page', () => {
  assert.match(byId(pageChatPresets(context({ questionCount: 7 })), 'skipped')!.message, /only 7 questions/);
  assert.match(byId(pageChatPresets(context({ questionCount: 1 })), 'skipped')!.message, /only 1 question\./);
  const empty = byId(pageChatPresets(context({ questionCount: 0 })), 'skipped')!.message;
  assert.match(empty, /no questions in the list yet/);
  assert.doesNotMatch(empty, /only 0/);
  assert.match(byId(pageChatPresets(context({ questionCount: 7 })), 'count')!.message, /7 questions in my list/);
});

test('the missing-solution message names the questions, and says so plainly when none are known', () => {
  const named = byId(pageChatPresets(context({ withoutSolution: ['Q.6', 'Q.7', 'Q.9'] })), 'solutions')!.message;
  assert.match(named, /Q\.6, Q\.7, Q\.9/);
  assert.match(named, /both Hindi and English/);
  assert.match(named, /option letter/);
  const none = byId(pageChatPresets(context()), 'solutions')!.message;
  assert.doesNotMatch(none, /Q\./);
  assert.match(none, /missing/);
  // a long list is cut, with the rest counted
  const many = Array.from({ length: 20 }, (_, i) => `Q.${i + 1}`);
  const cut = byId(pageChatPresets(context({ withoutSolution: many })), 'solutions')!.message;
  assert.match(cut, /Q\.12 and 8 more/);
  assert.doesNotMatch(cut, /Q\.13/);
  assert.ok(cut.length <= 520);
});

test('without the original page only the corrections that work from the questions are offered', () => {
  const presets = pageChatPresets(context({ hasSource: false, withoutSolution: ['Q.2'] }));
  assert.deepEqual(presets.map(p => p.id), ['solutions', 'symbols', 'language', 'numbers', 'duplicates', 'math']);
  for (const gone of ['skipped', 'options', 'answer', 'incomplete', 'count', 'figures']) assert.equal(byId(presets, gone), undefined, gone);
});

test('passage problems have their own messages, and the chat AI is told how a passage and its language are kept', () => {
  const presets = pageChatPresets(context());
  assert.match(byId(presets, 'passage')!.message, /passage.*from the scan, complete and unchanged/);
  assert.match(byId(presets, 'passage')!.message, /Do not touch/);
  assert.match(byId(presets, 'passage-language')!.message, /English-paper passage was translated into Hindi/);
  assert.match(byId(presets, 'passage-language')!.message, /both the Hindi and English fields must hold that same original text/);
  const prompt = pageChatPrompt(16, [], '', [], 'passage missing hai');
  assert.match(prompt, /passage, directions or data table goes at the start of the stem of every question that uses it/);
  assert.match(prompt, /original printed language in BOTH question_hi and question_en, never translate them/);
});

test('messages that ask for a change say what must stay as it is, and the informational ones change nothing', () => {
  const presets = pageChatPresets(context());
  assert.match(byId(presets, 'symbols')!.message, /Do not change any other text/);
  assert.match(byId(presets, 'count')!.message, /Do not change anything yet/);
  assert.match(byId(presets, 'figures')!.message, /Do not change any figure yourself/);
  assert.match(byId(presets, 'skipped')!.message, /Do not add again/);
  assert.match(byId(presets, 'answer')!.message, /✓/);
});
