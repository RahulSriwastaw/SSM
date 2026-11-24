/**
 * Writes the missing solutions of a list of questions, one AI call per question.
 *
 * - at most `concurrency` calls at a time, so a page of questions does not hit a rate limit all at once
 * - a failed call is tried again once after a short wait
 * - an empty answer from the AI counts as a failure; it must never leave the placeholder looking like a solution
 * - quota, plan and block errors repeat for every question, so they stop the whole fill at once
 * - the result says how many were written and how many failed, and why, so the screen can tell the teacher
 *
 * Pure orchestration with no imports: the AI call is passed in, so tests can use a fake one.
 */

export interface SolutionFields { solution_hi?: string; solution_en?: string; difficulty_level?: string }

export interface SolutionFillOptions<T> {
  /** Which questions need a solution written. */
  needs: (item: T) => boolean;
  concurrency?: number;
  /** Extra attempts after the first one. */
  retries?: number;
  retryDelayMs?: number;
  signal?: AbortSignal;
  /** Called as soon as one solution is written (for example to show it on screen at once). */
  onSolved?: (before: T, after: T) => void;
  onProgress?: (done: number, total: number) => void;
}

export interface SolutionFillResult<T> {
  items: T[];
  solved: number;
  failed: number;
  /** The first reason a solution could not be written. */
  error?: string;
}

/** Errors that will repeat for every question: stop instead of trying the rest. */
const STOPS_THE_FILL = new Set(['ApiPlanError', 'ApiLimitError', 'ApiBlockedError', 'AbortError']);

/** The old rule of the extractor: a solution under 36 characters in either language is worth writing again. */
export const needsDeepSolution = (item: SolutionFields) =>
  !((item.solution_hi?.length ?? 0) > 35 && (item.solution_en?.length ?? 0) > 35);

/** The note shown on a page when some of its solutions could not be written. */
export const solutionFailureNote = (failed: number, error?: string) =>
  `${failed} solution${failed === 1 ? '' : 's'} could not be written${error ? ` (${error})` : ''}. Open AI tools and press Auto-solve all to try again.`;

/** Is this page note the one above? (It is cleared again once every question on the page has a real solution.) */
export const isSolutionFailureNote = (note?: string) => !!note && note.includes('could not be written');

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error ?? 'unknown error')).slice(0, 200);

// T comes from `items` only (NoInfer): a helper such as needsDeepSolution that accepts any SolutionFields must not widen it.
export async function fillMissingSolutions<T extends SolutionFields>(
  items: T[],
  solve: (item: NoInfer<T>) => Promise<SolutionFields>,
  options: SolutionFillOptions<NoInfer<T>>,
): Promise<SolutionFillResult<T>> {
  const { needs, signal, onSolved, onProgress } = options;
  const concurrency = Math.max(1, options.concurrency ?? 3);
  const retries = Math.max(0, options.retries ?? 1);
  const retryDelayMs = options.retryDelayMs ?? 1200;

  const out = [...items];
  const todo = items.map((item, index) => ({ item, index })).filter(({ item }) => needs(item));
  let next = 0, handled = 0, solved = 0, failed = 0, stopped = false;
  let error: string | undefined;

  const worker = async () => {
    while (!stopped) {
      const at = next++;
      if (at >= todo.length) return;
      if (signal?.aborted) { stopped = true; return; }
      const { item, index } = todo[at];
      let result: T | undefined;
      let lastError: unknown;
      for (let attempt = 0; attempt <= retries && !result; attempt++) {
        try {
          const written = await solve(item);
          const hi = written.solution_hi?.trim(), en = written.solution_en?.trim();
          if (!hi && !en) throw new Error('The AI returned an empty solution.');
          result = { ...item, solution_hi: hi || item.solution_hi, solution_en: en || item.solution_en,
            difficulty_level: written.difficulty_level || item.difficulty_level };
        } catch (caught) {
          lastError = caught;
          if (signal?.aborted || STOPS_THE_FILL.has((caught as { name?: string })?.name ?? '')) break;
          if (attempt < retries) await wait(retryDelayMs);
        }
      }
      if (result) {
        out[index] = result;
        solved++;
        onSolved?.(item, result);
      } else if (signal?.aborted) {
        stopped = true;
        return;
      } else {
        failed++;
        error ||= reason(lastError);
        if (STOPS_THE_FILL.has((lastError as { name?: string })?.name ?? '')) stopped = true;
      }
      handled++;
      onProgress?.(handled, todo.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  // Questions never reached because a quota or plan error stopped the fill did not get their solution either.
  if (!signal?.aborted && handled < todo.length) failed += todo.length - handled;
  return { items: out, solved, failed, error };
}
