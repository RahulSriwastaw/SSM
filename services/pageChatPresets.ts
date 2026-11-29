/**
 * Ready-made messages for the Page chat: the corrections a teacher asks for most often when the AI got a page wrong
 * (skipped questions, missing solutions, wrong options or answers, stray symbols, mixed languages ...).
 *
 * A click puts the message in the box, the teacher can edit it and press Send. Messages that need the original page
 * are left out when the page has no scan, and the counts and question numbers come from the page itself.
 *
 * Pure functions with no imports, so the screen and the tests share them.
 */

export interface PagePreset {
  id: string;
  /** Short text on the button. */
  label: string;
  /** What is put in the message box. */
  message: string;
  /** Shown under "More" instead of in the first row. */
  more?: boolean;
}

export interface PagePresetContext {
  /** Questions currently extracted from this page. */
  questionCount: number;
  /** Question numbers whose solution is missing or only the answer, e.g. ["Q.6", "Q.7"]. */
  withoutSolution: string[];
  /** The page has its original scan or source text, so the AI can compare with it. */
  hasSource: boolean;
}

const MAX_NAMED = 12;
const questions = (n: number) => `${n} question${n === 1 ? '' : 's'}`;

export function pageChatPresets({ questionCount, withoutSolution, hasSource }: PagePresetContext): PagePreset[] {
  const named = withoutSolution.length > MAX_NAMED
    ? `${withoutSolution.slice(0, MAX_NAMED).join(', ')} and ${withoutSolution.length - MAX_NAMED} more`
    : withoutSolution.join(', ');

  // Presets that compare with the original page; without a scan the AI has nothing to compare with.
  const withSource: PagePreset[] = [
    {
      id: 'skipped', label: 'Skipped questions',
      message: questionCount
        ? `Count every question printed on this page from top to bottom. The list currently has only ${questions(questionCount)}. Add each skipped question from the scan with its printed number, options, answer and solution. Do not add again any question that is already in the list.`
        : 'This page has no questions in the list yet. Add every question on the page from the scan, top to bottom, with its printed number, options, answer and solution.',
    },
    {
      id: 'options', label: 'Wrong options',
      message: 'Some questions have wrong or out-of-order options. Compare every option of every question with the scan and correct the ones that differ. Do not keep the (a)/(b)/(c)/(d) label inside the option text.',
    },
    {
      id: 'answer', label: 'Wrong answer',
      message: 'Check every answer against the scan: the option with a green ✓ is the correct answer, options with a red ✗ are wrong. Correct any answer that differs from the scan and do not change anything else.',
    },
    {
      id: 'passage', label: 'Passage missing',
      message: 'Some questions are missing their passage, directions or data. Copy the passage printed on the page (comprehension, cloze test, directions or table/data) from the scan, complete and unchanged, to the start of every question based on it. Do not touch questions that already include their passage.',
    },
    {
      id: 'passage-language', label: 'Passage language wrong', more: true,
      message: 'The passage is in the wrong language: an English-paper passage was translated into Hindi (or a Hindi-paper passage into English). A passage must stay in the original language printed on the page, and in a language paper both the Hindi and English fields must hold that same original text. Replace any passage in the wrong language with the original text from the scan.',
    },
  ];

  const solutions: PagePreset = {
    id: 'solutions', label: 'Solution missing',
    message: withoutSolution.length
      ? `These questions have no proper solution (only the answer or very short text): ${named}. Write a complete step-by-step solution for each in both Hindi and English. Do not write the option letter (A/B/C/D) in the solution.`
      : 'For every question whose solution is missing or only states the answer, write a complete step-by-step solution in both Hindi and English. Do not write the option letter (A/B/C/D) in the solution.',
  };

  const rest: PagePreset[] = [
    ...(hasSource ? [{
      id: 'incomplete', label: 'Incomplete question', more: true,
      message: 'Some question texts or options are incomplete or cut off. Complete them from the scan. Do not guess anything that cannot be read clearly.',
    }] : []),
    {
      id: 'symbols', label: 'Stray symbols', more: true,
      message: 'Remove stray page marks from questions and options: a lone "/", "Ans", ✓ ✗ marks and (a)/(b)/(c)/(d) labels in front of options. Do not change any other text.',
    },
    {
      id: 'language', label: 'Hindi/English mix', more: true,
      message: 'Keep only Hindi in the Hindi fields and only English in the English fields (options and solutions too). Where one field mixes both languages, split them. In English or Hindi language papers both fields must keep the original language.',
    },
    {
      id: 'numbers', label: 'Wrong question numbers', more: true,
      message: 'Correct the question numbers (printed reference) to match the numbers printed on the page, in the same order.',
    },
    {
      id: 'duplicates', label: 'Duplicate questions', more: true,
      message: 'If any question appears twice on this page, remove the extra copy. Remove only the second copy and keep the first.',
    },
    {
      id: 'math', label: 'Wrong formula/symbol', more: true,
      message: 'Check and correct formulas, math symbols and special characters in questions and options (fix the LaTeX). Do not change text that is already correct.',
    },
    ...(hasSource ? [
      {
        id: 'count', label: 'How many questions?', more: true,
        message: `How many questions are on this page in total, and what are their printed numbers? Compare with the ${questions(questionCount)} in my list and tell me which numbers are missing. Do not change anything yet; only report.`,
      },
      {
        id: 'figures', label: 'Questions with figures', more: true,
        message: 'Which questions on this page have a figure or diagram? Reply with the question numbers only. Do not change any figure yourself.',
      },
    ] : []),
  ];

  return [...(hasSource ? withSource : []), solutions, ...rest];
}
