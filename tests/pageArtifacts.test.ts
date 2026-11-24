import test from 'node:test';
import assert from 'node:assert/strict';
import { stripOptionArtifacts, stripPageArtifacts, stripStemArtifacts } from '../services/pageArtifacts';
import { parseAiOutputToMockTestItems } from '../services/mocktestService';

const plain = (html?: string) => (html ?? '').replace(/<[^>]+>/g, '').trim();

test('the lone slash a table border leaves at the end of an option is removed', () => {
  assert.equal(stripOptionArtifacts('12 /'), '12');
  assert.equal(stripOptionArtifacts('NIIEU /'), 'NIIEU');
  assert.equal(stripOptionArtifacts('<p>12 /</p>'), '<p>12</p>');
  assert.equal(stripOptionArtifacts('<p>NIIEU  /  </p>'), '<p>NIIEU</p>');
  assert.equal(stripOptionArtifacts('12/'), '12');
  assert.equal(stripOptionArtifacts('दिल्ली /'), 'दिल्ली');
});

test('a slash that is part of the content stays', () => {
  for (const real of ['60 km/h', 'आय / व्यय', '3/4', 'and/or', '<p>a / b</p>', '|x|', 'A | B']) {
    assert.equal(stripOptionArtifacts(real), real);
  }
  assert.equal(stripOptionArtifacts('/'), '/', 'a slash that is the whole option is not guessed at');
  const withImage = '<p><img src="https://drive.test/a.png" /> /</p>';
  assert.equal(stripOptionArtifacts(withImage), withImage, 'markup is never touched');
  assert.equal(stripOptionArtifacts('\\(x/\\)'), '\\(x/\\)');
  assert.equal(stripOptionArtifacts(''), '');
});

test('the Ans label of an answer-key column is removed from the end of the question only', () => {
  assert.equal(stripStemArtifacts('What should come in place of the question mark (?) in the given series? 208 190 163 127 82 ? Ans'),
    'What should come in place of the question mark (?) in the given series? 208 190 163 127 82 ?');
  assert.equal(stripStemArtifacts("'NICHE' can be written as: Ans"), "'NICHE' can be written as:");
  assert.equal(stripStemArtifacts('<p>Find the missing number. Ans</p>'), '<p>Find the missing number.</p>');
  assert.equal(stripStemArtifacts('<p>Find the missing number. Ans:</p>'), '<p>Find the missing number.</p>');
  assert.equal(stripStemArtifacts('<p>Find the missing number.</p><p>Ans</p>'), '<p>Find the missing number.</p>');
  // real content stays
  for (const real of ['Ans is the first word of this question?', 'What is the full form of ANS?', 'Choose the correct Answer', 'Find the Ansel', '<p>Why is Ans. used here?</p>']) {
    assert.equal(stripStemArtifacts(real), real);
  }
  assert.equal(stripStemArtifacts(''), '');
});

test('an item is fixed in both languages, and returned as is when there is nothing to fix', () => {
  const item = { question_hi: 'प्रकार लिखा जा सकता है: Ans', question_en: "'NICHE' can be written as: Ans",
    option1_hi: 'NIIET', option2_hi: 'MIIET', option3_hi: 'MIIEU', option4_hi: 'NIIEU /',
    option1_en: 'NIIET', option2_en: 'MIIET', option3_en: 'MIIEU', option4_en: 'NIIEU /' };
  const fixed = stripPageArtifacts(item);
  assert.deepEqual([fixed.question_hi, fixed.question_en], ['प्रकार लिखा जा सकता है:', "'NICHE' can be written as:"]);
  assert.deepEqual([fixed.option4_hi, fixed.option4_en, fixed.option1_en], ['NIIEU', 'NIIEU', 'NIIET']);
  assert.equal(stripPageArtifacts(fixed), fixed);
});

test('through the parser: the page 2 questions come out clean', () => {
  const items = parseAiOutputToMockTestItems('```json\n' + JSON.stringify([
    { question_r: 6, question_hi: 'दी गई श्रृंखला में प्रश्न चिह्न (?) के स्थान पर क्या आना चाहिए?', question_en: 'What should come in place of the question mark (?) in the given series? 208 190 163 127 82 ? Ans',
      option1_hi: '28', option2_hi: '54', option3_hi: '45', option4_hi: '12 /', option1_en: '28', option2_en: '54', option3_en: '45', option4_en: '12 /',
      answer: 'A', solution_hi: '', solution_en: '', source_question_reference: 'Q.6' },
  ]) + '\n```', 'RRB', 1);
  const [item] = items;
  assert.equal(plain(item.question_en), 'What should come in place of the question mark (?) in the given series? 208 190 163 127 82 ?');
  assert.deepEqual([plain(item.option4_hi), plain(item.option4_en)], ['12', '12']);
});
