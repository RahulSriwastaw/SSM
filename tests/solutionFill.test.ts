import test from 'node:test';
import assert from 'node:assert/strict';
import { fillMissingSolutions, needsDeepSolution, type SolutionFields } from '../services/solutionFill';
import { hasPlaceholderSolution, parseAiOutputToMockTestItems } from '../services/mocktestService';

type Q = SolutionFields & { id: number };
const long = 'This is a full step-by-step solution that is clearly long enough to count.';
const question = (id: number, hi = '28', en = '28'): Q => ({ id, solution_hi: hi, solution_en: en, difficulty_level: 'easy' });
const written = (id: number) => ({ solution_hi: `${long} (hi ${id})`, solution_en: `${long} (en ${id})`, difficulty_level: 'medium' });
const fast = { retryDelayMs: 1 };

test('only the questions that need a solution are sent, and the rest stay as they were', async () => {
  const items = [question(1), question(2, long, long), question(3)];
  const asked: number[] = [];
  const result = await fillMissingSolutions(items, async item => { asked.push(item.id); return written(item.id); }, { needs: needsDeepSolution, ...fast });
  assert.deepEqual(asked.sort(), [1, 3]);
  assert.equal(result.items[1], items[1], 'a question that already has a long solution is the same object');
  assert.match(result.items[0].solution_en!, /en 1/);
  assert.equal(result.items[0].difficulty_level, 'medium');
  assert.deepEqual([result.solved, result.failed, result.error], [2, 0, undefined]);
});

test('a short solution counts as missing, a long one in both languages does not', () => {
  assert.equal(needsDeepSolution(question(1)), true);
  assert.equal(needsDeepSolution(question(1, long, '28')), true);
  assert.equal(needsDeepSolution(question(1, '', long)), true);
  assert.equal(needsDeepSolution(question(1, long, long)), false);
});

test('a call that fails once is tried again; one that keeps failing is counted with its reason', async () => {
  const calls = new Map<number, number>();
  const result = await fillMissingSolutions([question(1), question(2), question(3)], async item => {
    calls.set(item.id, (calls.get(item.id) ?? 0) + 1);
    if (item.id === 1 && calls.get(1)! < 2) throw new Error('temporary glitch');
    if (item.id === 2) throw new Error('model overloaded');
    return written(item.id);
  }, { needs: needsDeepSolution, ...fast });
  assert.deepEqual([calls.get(1), calls.get(2), calls.get(3)], [2, 2, 1]);
  assert.deepEqual([result.solved, result.failed, result.error], [2, 1, 'model overloaded']);
  assert.equal(result.items[1].solution_hi, '28', 'the failed question keeps what it had');
});

test('an empty answer from the AI is a failure, never a solution', async () => {
  const result = await fillMissingSolutions([question(1), question(2)], async item =>
    item.id === 1 ? { solution_hi: '  ', solution_en: '' } : written(item.id), { needs: needsDeepSolution, ...fast });
  assert.deepEqual([result.solved, result.failed], [1, 1]);
  assert.equal(result.error, 'The AI returned an empty solution.');
  assert.equal(result.items[0].solution_en, '28');
  // one language is enough: the other keeps what the question had
  const half = await fillMissingSolutions([question(1)], async () => ({ solution_hi: long }), { needs: needsDeepSolution, ...fast });
  assert.deepEqual([half.items[0].solution_hi, half.items[0].solution_en, half.solved], [long, '28', 1]);
});

test('a plan, limit or block error stops the whole fill instead of trying every question', async () => {
  let calls = 0;
  const quota = Object.assign(new Error('Plan tokens used up.'), { name: 'ApiPlanError' });
  const result = await fillMissingSolutions([1, 2, 3, 4, 5].map(id => question(id)), async () => { calls++; throw quota; },
    { needs: needsDeepSolution, concurrency: 1, ...fast });
  assert.equal(calls, 1, 'no retry and no further questions after a plan error');
  assert.deepEqual([result.solved, result.failed, result.error], [0, 5, 'Plan tokens used up.']);
});

test('no more than the allowed number of calls run at the same time, and progress is reported', async () => {
  let running = 0, peak = 0;
  const progress: number[] = [];
  const solvedNow: number[] = [];
  const result = await fillMissingSolutions([1, 2, 3, 4, 5, 6, 7].map(id => question(id)), async item => {
    running++; peak = Math.max(peak, running);
    await new Promise(resolve => setTimeout(resolve, 15));
    running--;
    return written(item.id);
  }, { needs: needsDeepSolution, concurrency: 2, onProgress: done => progress.push(done), onSolved: (_, after) => solvedNow.push(after.id), ...fast });
  assert.equal(peak, 2);
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(solvedNow.sort(), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(result.solved, 7);
});

test('stopping the extraction stops the fill, and the unfinished questions are not counted as failures', async () => {
  const controller = new AbortController();
  let calls = 0;
  const result = await fillMissingSolutions([1, 2, 3, 4].map(id => question(id)), async item => {
    calls++;
    if (item.id === 2) controller.abort();
    return written(item.id);
  }, { needs: needsDeepSolution, concurrency: 1, signal: controller.signal, ...fast });
  assert.equal(calls, 2);
  assert.deepEqual([result.solved, result.failed], [2, 0]);
  assert.equal(result.items[3].solution_hi, '28');
});

test('the page 2 placeholders ("28", "MIIEU") count as missing, and get a real solution', async () => {
  const items = parseAiOutputToMockTestItems('```json\n' + JSON.stringify([
    { question_r: 1, question_hi: 'श्रृंखला में क्या आना चाहिए?', question_en: 'What should come next? 208 190 163 127 82 ? Ans',
      option1_hi: '28', option2_hi: '54', option3_hi: '45', option4_hi: '12 /', option1_en: '28', option2_en: '54', option3_en: '45', option4_en: '12 /',
      answer: 'A', solution_hi: '', solution_en: '', source_question_reference: 'Q.1' },
    { question_r: 2, question_hi: 'NICHE को किस प्रकार लिखा जा सकता है:', question_en: "'NICHE' can be written as: Ans",
      option1_hi: 'NIIET', option2_hi: 'MIIET', option3_hi: 'MIIEU', option4_hi: 'NIIEU /', option1_en: 'NIIET', option2_en: 'MIIET', option3_en: 'MIIEU', option4_en: 'NIIEU /',
      answer: 'C', solution_hi: '', solution_en: '', source_question_reference: 'Q.2' },
  ]) + '\n```', 'RRB', 1);
  assert.deepEqual(items.map(item => item.solution_en.replace(/<[^>]+>/g, '')), ['28', 'MIIEU'], 'the parser falls back to the option text');
  assert.ok(items.every(hasPlaceholderSolution), 'both are placeholders');
  const filled = await fillMissingSolutions(items, async item => written(item.question_r), { needs: hasPlaceholderSolution, ...fast });
  assert.deepEqual([filled.solved, filled.failed], [2, 0]);
  assert.ok(filled.items.every(item => !hasPlaceholderSolution(item)), 'now they are real solutions');
  // a question that already has a real solution is left alone
  assert.equal(hasPlaceholderSolution(filled.items[0]), false);
});

test('nothing to do returns the same questions', async () => {
  const items = [question(1, long, long)];
  const result = await fillMissingSolutions(items, async () => { throw new Error('must not be called'); }, { needs: needsDeepSolution, ...fast });
  assert.deepEqual([result.solved, result.failed], [0, 0]);
  assert.equal(result.items[0], items[0]);
});
