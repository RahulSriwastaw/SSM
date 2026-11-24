/**
 * Turns a cropped figure into a clean SVG (and the PNG preview made from it) with the AI engine of the run.
 * Shared by the page Multi-Crop tool; it used to live inside the per-question "Create SVG" dialog.
 */
import { renderFigureSvg, sanitizeFigureSvg } from './converterFigures';
import { extractWithStudyAiBridge, type AiProvider } from './studyAiBridgeService';
import { recreateFigureSvg } from './geminiService';
import type { DirectModel } from './claudeModels';
import { SVG_FIGURE_INSTRUCTION } from './figurePrompt';

export interface SvgFigure { svg: string; png: string }

export async function createSvgFromCrop(region: string, options: {
  engine: string; provider: AiProvider; model: DirectModel; signal?: AbortSignal;
}): Promise<SvgFigure> {
  let svg: string | undefined;
  if (options.engine === 'bridge') {
    const result = await extractWithStudyAiBridge({ base64Image: region, provider: options.provider, responseFormat: 'text',
      prompt: SVG_FIGURE_INSTRUCTION + ' Recreate this selected figure. Return only the SVG markup or NONE.',
      fileName: 'question-figure.png', mimeType: region.split(';')[0].slice(5), signal: options.signal });
    svg = result.rawText.match(/<svg\b[\s\S]*?<\/svg>/i)?.[0];
    // Bridge replies may wrap the SVG in a JSON string; undo JSON escapes.
    if (svg && /\\["n/]/.test(svg)) svg = svg.replace(/\\n/g, '\n').replace(/\\t/g, ' ').replace(/\\(["/\\])/g, '$1');
  } else {
    svg = await recreateFigureSvg(region, options.model, options.signal);
  }
  if (options.signal?.aborted) throw new DOMException('Stopped.', 'AbortError');
  const clean = svg ? sanitizeFigureSvg(svg) : undefined;
  const png = clean ? await renderFigureSvg(clean) : undefined;
  if (!clean || !png) throw new Error('SVG could not be made for this figure.');
  return { svg: clean, png };
}

/**
 * Runs at most `size` tasks at a time; the rest wait their turn. The browser bridge can only drive one AI chat at once,
 * the direct API can take a few in parallel.
 */
export function createLimiter(size: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (running >= size) await new Promise<void>(resolve => waiting.push(resolve));
    running++;
    try { return await task(); }
    finally {
      running--;
      waiting.shift()?.();
    }
  };
}
