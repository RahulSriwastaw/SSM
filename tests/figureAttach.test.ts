import test from 'node:test';
import assert from 'node:assert/strict';
import { applyFigureUploads, figureTargets } from '../services/figureAttach';
import { createLimiter } from '../services/figureSvg';
import type { MockTestMcqItem } from '../types';

const question = (id: string, extra: Partial<MockTestMcqItem> = {}): MockTestMcqItem => ({
  id, question_r: 14, question_type: 'MCQ', question_hi: '<p>दर्पण प्रतिबिंब चुनें</p>', question_en: '<p>Select the mirror image</p>',
  option1_hi: '1', option2_hi: '2', option3_hi: '3', option4_hi: '4', option1_en: '1', option2_en: '2', option3_en: '3', option4_en: '4',
  solution_hi: '', solution_en: '', answer: 'D', set_name: 'S', difficulty_level: 'easy', ...extra,
} as MockTestMcqItem);

test('question, option and solution figures land in the right fields, in both languages', () => {
  const updated = applyFigureUploads(question('q'), [
    { targetField: 'question', url: 'https://d/q.png' },
    { targetField: 'option4', url: 'https://d/d.png', svg: true },
    { targetField: 'solution', url: 'https://d/s.png' },
  ]);
  assert.match(updated.question_hi, /दर्पण[\s\S]*https:\/\/d\/q\.png/);
  assert.match(updated.question_en, /mirror image[\s\S]*https:\/\/d\/q\.png/);
  assert.match(updated.option4_hi, /^<img src="https:\/\/d\/d\.png" alt="Option D"/);
  assert.equal(updated.option4_en, updated.option4_hi);
  assert.equal(updated.option1_en, '1', 'other options are untouched');
  assert.match(updated.solution_en, /s\.png/);
  assert.equal(updated.hash_figure, 'https://d/q.png, https://d/d.png, https://d/s.png');
  assert.match(updated.figure_notes!, /option4 svg/);
});

test('attaching the same figure again does not add it twice, and old figures are kept', () => {
  const once = applyFigureUploads(question('q', { hash_figure: 'https://d/old.png' }), [{ targetField: 'question', url: 'https://d/q.png' }]);
  const twice = applyFigureUploads(once, [{ targetField: 'question', url: 'https://d/q.png' }]);
  assert.equal(twice.question_en.split('https://d/q.png').length - 1, 1);
  assert.equal(twice.hash_figure, 'https://d/old.png, https://d/q.png');
});

test('with "share with the group" only the question figures go to the other questions of the passage group', () => {
  const all = [question('a', { passageGroupId: 'g' }), question('b', { passageGroupId: 'g' }), question('c', { passageGroupId: 'h' }), question('d')];
  const uploads = [{ targetField: 'question' as const, url: 'https://d/table.png' }, { targetField: 'option1' as const, url: 'https://d/a.png' }];
  assert.deepEqual(figureTargets(all, 'a', uploads, false).map(t => t.question.id), ['a']);
  const shared = figureTargets(all, 'a', uploads, true);
  assert.deepEqual(shared.map(t => [t.question.id, t.uploads.length]), [['a', 2], ['b', 1]]);
  assert.equal(shared[1].uploads[0].url, 'https://d/table.png');
  assert.deepEqual(figureTargets(all, 'd', uploads, true).map(t => t.question.id), ['d'], 'a question without a group is alone');
  assert.deepEqual(figureTargets(all, 'missing', uploads, true), []);
});

test('the limiter never runs more tasks at once than allowed, and runs them all', async () => {
  const run = createLimiter(2);
  let running = 0, peak = 0;
  const results = await Promise.all([1, 2, 3, 4, 5].map(n => run(async () => {
    running++; peak = Math.max(peak, running);
    await new Promise(r => setTimeout(r, 10));
    running--;
    if (n === 3) throw new Error('three failed');
    return n;
  }).catch(e => (e as Error).message)));
  assert.equal(peak, 2);
  assert.deepEqual(results, [1, 2, 'three failed', 4, 5], 'a failed task frees its place for the next one');
  const single = createLimiter(1);
  const order: number[] = [];
  await Promise.all([1, 2, 3].map(n => single(async () => { order.push(n); await new Promise(r => setTimeout(r, 5)); })));
  assert.deepEqual(order, [1, 2, 3]);
});
