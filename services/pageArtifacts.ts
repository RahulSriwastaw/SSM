/**
 * Page "furniture" the AI sometimes copies into a question: the table border or separator line read as a lone "/" at the
 * end of an option ("12 /", "NIIEU /"), and the "Ans" label of an answer-key column read as the last word of the
 * question ("... 82 ? Ans"). Neither is part of the question, so they are removed.
 *
 * Only these exact artifacts are touched: a "/" inside text ("km/h", "आय / व्यय"), a "|" (absolute value) and a capitalised
 * "ANS" (autonomic nervous system) are real content and stay.
 *
 * Pure functions with no imports, so the browser, the backend and the tests can all use them.
 */

/** Tags other than the <p> wrapper mean real markup (image, table, list): the text is left alone. */
const hasMarkup = (text: string) => /<(?!\/?p\b)[^>]*>/i.test(text);
const unwrap = (text: string) => text.replace(/^\s*<p>\s*/i, '').replace(/\s*<\/p>\s*$/i, '');
const rewrap = (like: string, inner: string) => /^\s*<p>/i.test(like) ? `<p>${inner}</p>` : inner;

/** An option without the lone "/" the table border left at its end. */
export function stripOptionArtifacts(option: string): string {
  if (!option || hasMarkup(option)) return option;
  const inner = unwrap(option);
  const cleaned = inner.replace(/\s*\/\s*$/, '').replace(/\s+$/, '');
  // A "/" that is the whole option (the division sign), or sits inside a formula such as "\(a/\)", is real content.
  if (!cleaned || cleaned === inner.trim() || /\\\([^)]*$/.test(cleaned)) return option;
  return rewrap(option, cleaned);
}

/** A question without the answer-key label "Ans" (also "Ans." and "Ans:") at its very end. */
export function stripStemArtifacts(stem: string): string {
  if (!stem) return stem;
  const cleaned = stem
    .replace(/(^|[\s>])Ans\b[.:]?(?=\s*(?:<\/[a-z0-9]+>\s*)*$)/, '$1')
    .replace(/(?:<p>\s*<\/p>\s*)+$/i, '')
    .replace(/[ \t]+(?=\s*<\/p>\s*$)/i, '')
    .replace(/[ \t]+$/, '');
  return cleaned === stem ? stem : cleaned;
}

/** Fixes the options and the question text of one item. Returns the same object when nothing needed fixing. */
export function stripPageArtifacts<T extends object>(item: T): T {
  const fields = item as Record<string, unknown>;
  const changes: Record<string, string> = {};
  for (const language of ['hi', 'en']) {
    for (let n = 1; n <= 5; n++) {
      const key = `option${n}_${language}`;
      const value = fields[key];
      if (typeof value === 'string') {
        const fixed = stripOptionArtifacts(value);
        if (fixed !== value) changes[key] = fixed;
      }
    }
    const stemKey = `question_${language}`;
    const stem = fields[stemKey];
    if (typeof stem === 'string') {
      const fixed = stripStemArtifacts(stem);
      if (fixed !== stem) changes[stemKey] = fixed;
    }
  }
  return Object.keys(changes).length ? { ...item, ...changes } : item;
}
