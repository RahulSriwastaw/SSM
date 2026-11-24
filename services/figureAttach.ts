/**
 * Puts uploaded figures into a question: a question or solution figure is added after the text (both languages),
 * an option figure becomes the option itself. The URLs are also kept in hash_figure.
 */
import type { MockTestMcqItem } from '../types';
import { buildOptionFigureTag, buildQuestionFigureTag, type FigureTargetField } from './figureStorageService';

export interface UploadedFigure { targetField: FigureTargetField; url: string; storageProvider?: string; svg?: boolean }

export function applyFigureUploads(question: MockTestMcqItem, uploads: UploadedFigure[]): MockTestMcqItem {
  const updated: MockTestMcqItem = { ...question };
  const qNum = question.question_r ?? '';
  for (const upload of uploads) {
    const field = upload.targetField;
    if (field.startsWith('option')) {
      const n = parseInt(field.replace('option', ''), 10);
      if (!(n >= 1 && n <= 5)) continue;
      const tag = buildOptionFigureTag(upload.url, String.fromCharCode(64 + n));
      updated[`option${n}_hi` as 'option1_hi'] = tag;
      updated[`option${n}_en` as 'option1_en'] = tag;
    } else if (field === 'question' || field === 'solution') {
      const tag = buildQuestionFigureTag(upload.url, `${qNum} ${field}`);
      for (const lang of ['hi', 'en'] as const) {
        const key = `${field}_${lang}` as const;
        const current = updated[key] || '';
        if (!current.includes(upload.url)) updated[key] = current ? `${current}\n${tag}` : tag;
      }
    }
  }
  const existing = (updated.hash_figure || '').split(',').map(url => url.trim()).filter(Boolean);
  updated.hash_figure = [...new Set([...existing, ...uploads.map(upload => upload.url)])].join(', ');
  if (uploads.length) {
    updated.figure_notes = `Attached ${uploads.length} figure(s) (${uploads.map(u => `${u.targetField}${u.svg ? ' svg' : ''}@${u.storageProvider || 'drive'}`).join(', ')})`;
  }
  return updated;
}

/**
 * Which questions get the figures: the target, or with `shared` every question of its passage group. Only question
 * figures (shared diagram, data table) are shared; option and solution figures stay with the target question.
 */
export function figureTargets(questions: MockTestMcqItem[], targetId: string, uploads: UploadedFigure[], shared: boolean) {
  const target = questions.find(q => q.id === targetId);
  if (!target) return [];
  const result = [{ question: target, uploads }];
  if (!shared || !target.passageGroupId) return result;
  const questionFigures = uploads.filter(upload => upload.targetField === 'question');
  if (!questionFigures.length) return result;
  for (const sibling of questions) {
    if (sibling.id !== target.id && sibling.passageGroupId === target.passageGroupId) result.push({ question: sibling, uploads: questionFigures });
  }
  return result;
}
