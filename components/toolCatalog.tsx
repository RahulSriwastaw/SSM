import React from 'react';
import { FileSpreadsheet, FileText, Palette, Scissors, Share2, Split, Zap } from 'lucide-react';

/** Tools that open inside the app shell (each has its own address in App.tsx). */
export type AppTool = 'text-converter' | 'mcq-extractor' | 'qa-stitcher' | 'design-studio' | 'social-manager';
export type ToolCategory = 'exam' | 'documents' | 'social';

export interface ToolInfo {
  id: AppTool | 'csv-converter' | 'pdf-splitter';
  title: string;
  /** Short name for tight spaces (header, chips). */
  short: string;
  desc: string;
  output: string;
  category: ToolCategory;
  Icon: React.ComponentType<{ className?: string }>;
  /** Standalone pages load with a full page navigation instead of the in-app router. */
  href?: string;
  keywords: string;
}

export const TOOL_CATEGORIES: { id: ToolCategory; title: string; desc: string; tint: string }[] = [
  { id: 'exam', title: 'Exam & question bank', desc: 'MCQs, answer keys and test-portal CSVs', tint: 'text-amber-300 bg-amber-400/10 border-amber-400/25' },
  { id: 'documents', title: 'Documents & PDF', desc: 'Word files, page layouts and PDF clean-up', tint: 'text-sky-300 bg-sky-400/10 border-sky-400/25' },
  { id: 'social', title: 'Social media', desc: 'Accounts, AI captions and scheduled posts', tint: 'text-fuchsia-300 bg-fuchsia-400/10 border-fuchsia-400/25' },
];

export const TOOLS: ToolInfo[] = [
  { id: 'mcq-extractor', title: 'MCQ extractor', short: 'MCQ extractor', category: 'exam', Icon: Zap, output: 'CSV · DOCX',
    desc: 'Page-by-page bilingual MCQs with answers, solutions and LaTeX math.', keywords: 'question paper quiz answer key csv hindi english mocktest' },
  { id: 'csv-converter', title: 'Universal CSV converter', short: 'CSV converter', category: 'exam', Icon: FileSpreadsheet, output: 'CSV · audit report', href: '/csv-converter',
    desc: 'Map existing question banks to the 34-field template with validation.', keywords: 'question bank mapping columns alp gk' },
  { id: 'text-converter', title: 'Document to Word', short: 'Text / DOCX', category: 'documents', Icon: FileText, output: 'DOCX · Markdown',
    desc: 'Scanned PDFs, books and papers into clean, editable Word files.', keywords: 'pdf ocr word docx text extract scan book' },
  { id: 'design-studio', title: 'Design studio', short: 'Design studio', category: 'documents', Icon: Palette, output: 'Designed DOCX',
    desc: 'Chat with AI to restyle text with colours, layouts and slide-style pages.', keywords: 'design theme slides ppt style colour' },
  { id: 'qa-stitcher', title: 'Page stitcher', short: 'Page stitcher', category: 'documents', Icon: Split, output: 'PDF',
    desc: 'Crop and merge question and solution pages, or put several pages per sheet.', keywords: 'merge crop n-up layout pdf pages' },
  { id: 'pdf-splitter', title: 'PDF splitter & compressor', short: 'PDF splitter', category: 'documents', Icon: Scissors, output: 'PDF parts · ZIP', href: '/pdf-splitter',
    desc: 'Split big PDFs by size or page count and compress them in the browser.', keywords: 'split compress size zip pdf' },
  { id: 'social-manager', title: 'Social Media Manager', short: 'Social manager', category: 'social', Icon: Share2, output: 'Posts · schedule',
    desc: 'Connect YouTube, Facebook, Instagram, Telegram and more; write with AI and schedule to many accounts.', keywords: 'youtube facebook instagram telegram discord linkedin post schedule caption' },
];

export const toolById = (id: string) => TOOLS.find(t => t.id === id);
export const categoryOf = (tool: ToolInfo) => TOOL_CATEGORIES.find(c => c.id === tool.category)!;

const RECENT_KEY = 'textextract.recentTools';
/** Per-browser convenience only; failures (private mode, blocked storage) are ignored. */
export function recentTools(): ToolInfo[] {
  try { return (JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') as string[]).map(toolById).filter((t): t is ToolInfo => !!t).slice(0, 4); }
  catch { return []; }
}
export function rememberTool(id: string) {
  if (!toolById(id)) return;
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...(JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') as string[]).filter(x => x !== id)].slice(0, 6))); }
  catch { /* storage unavailable */ }
}
