import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Clock, Search, X } from 'lucide-react';
import { TOOLS, TOOL_CATEGORIES, categoryOf, recentTools, type ToolInfo } from './toolCatalog';

const fadeUp = { hidden: { opacity: 0, y: 10 }, visible: { opacity: 1, y: 0, transition: { duration: 0.3, ease: 'easeOut' as const } } };
const stagger = { hidden: { opacity: 0 }, visible: { opacity: 1, transition: { staggerChildren: 0.04 } } };

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

function ToolCard({ tool, onOpen }: { tool: ToolInfo; onOpen: (tool: ToolInfo) => void }) {
  const cat = categoryOf(tool);
  return (
    <motion.button variants={fadeUp} type="button" onClick={() => onOpen(tool)}
      className={`group card p-6 h-full w-full text-left flex flex-col transition-all hover:border-accent/50 hover:bg-white/[0.07] hover:-translate-y-0.5 ${tool.id === 'social-manager' ? 'sm:col-span-2 lg:col-span-2 bg-gradient-to-br from-accent/[0.14] to-[#FF6FB5]/[0.10]' : ''}`}>
      <div className="flex items-start justify-between gap-3 mb-4">
        <span className={`w-11 h-11 rounded-2xl border flex items-center justify-center [&>svg]:w-5 [&>svg]:h-5 ${cat.tint}`}><tool.Icon /></span>
        <span className="badge badge-neutral">{tool.output}</span>
      </div>
      <h3 className="font-display text-base font-bold text-ink mb-1.5">{tool.title}</h3>
      <p className="text-sm text-ink-3 leading-relaxed flex-1">{tool.desc}</p>
      <span className="mt-4 flex items-center gap-1.5 text-sm font-semibold text-accent-light">
        Open <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
      </span>
    </motion.button>
  );
}

const BENTO = ['social-manager', 'mcq-extractor', 'csv-converter', 'text-converter', 'design-studio', 'qa-stitcher', 'pdf-splitter'];
const CATEGORY_LABEL: Record<string, string> = { exam: 'text-amber-300', documents: 'text-sky-300', social: 'text-accent-light' };

function BentoTile({ tool, size, wide, fullOnPhone, onOpen }: { tool: ToolInfo; size: 'hero' | 'large' | 'small'; wide?: boolean; fullOnPhone?: boolean; onOpen: (tool: ToolInfo) => void }) {
  const cat = categoryOf(tool);
  if (size === 'small') return (
    <motion.button variants={fadeUp} type="button" onClick={() => onOpen(tool)}
      className={`group card p-5 text-left flex flex-col gap-2 min-h-[150px] transition-all hover:border-accent/50 hover:bg-white/[0.07] hover:-translate-y-0.5 ${fullOnPhone ? 'col-span-2' : 'col-span-1'} ${wide ? 'lg:col-span-6' : 'lg:col-span-4'}`}>
      <span className={`[&>svg]:w-5 [&>svg]:h-5 ${CATEGORY_LABEL[tool.category]}`}><tool.Icon /></span>
      <span className="mt-auto font-semibold text-ink">{tool.title}</span>
      <span className="text-[13px] text-ink-3 leading-snug line-clamp-2">{tool.desc}</span>
    </motion.button>
  );
  return (
    <motion.button variants={fadeUp} type="button" onClick={() => onOpen(tool)}
      className={`group card relative overflow-hidden p-7 col-span-2 text-left flex flex-col gap-3 min-h-[260px] transition-all hover:border-accent/50 hover:-translate-y-0.5 ${size === 'hero' ? 'lg:col-span-7' : 'lg:col-span-5'}`}>
      {size === 'hero' && <span className="absolute -right-16 -top-16 w-56 h-56 rounded-full bg-aurora-pink/25 blur-3xl pointer-events-none" />}
      <span className="flex items-center justify-between">
        <span className={`text-xs font-semibold tracking-[0.1em] uppercase ${CATEGORY_LABEL[tool.category]}`}>{cat.title}</span>
        <span className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center transition-transform group-hover:rotate-[-45deg]"><ArrowRight className="w-4 h-4" /></span>
      </span>
      <span className={`mt-auto font-display font-semibold tracking-[-0.02em] text-ink ${size === 'hero' ? 'text-3xl' : 'text-2xl'}`}>{tool.title}</span>
      <span className="text-ink-2 leading-relaxed max-w-md">{tool.desc}</span>
      <span className="badge badge-neutral self-start">{tool.output}</span>
    </motion.button>
  );
}

/** Signed-in home: find a tool fast, reopen recent ones, browse by category. */
export default function HomePage({ userName, onOpenTool }: { userName?: string | null; onOpenTool: (tool: ToolInfo) => void }) {
  const [query, setQuery] = useState('');
  const recent = useMemo(recentTools, []);
  const q = query.trim().toLowerCase();
  const matches = q ? TOOLS.filter(t => `${t.title} ${t.desc} ${t.keywords} ${categoryOf(t).title}`.toLowerCase().includes(q)) : TOOLS;
  const first = userName?.split(' ')[0];

  return (
    <div className="min-h-screen bg-canvas text-ink relative overflow-hidden">
      <main className="app-container relative pt-24 pb-16">
        {/* Hero: AI-first search */}
        <section className="max-w-3xl mx-auto text-center mb-12 pt-6 sm:pt-10">
          <span className="inline-flex items-center gap-2 rounded-full border border-line bg-white/[0.045] px-3.5 py-1.5 text-xs text-ink-2 mb-6">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />{greeting()}{first ? `, ${first}` : ''} · {TOOLS.length} tools ready
          </span>
          <h1 className="font-display text-4xl sm:text-6xl font-semibold tracking-[-0.035em] leading-[1.04] mb-4">
            Say it once.<br /><span className="font-serif-italic aurora-text text-[1.08em]">Published everywhere.</span>
          </h1>
          <p className="text-ink-2 text-base sm:text-lg mb-8 max-w-xl mx-auto">Your AI workspace for social posts, exam papers and documents.</p>
          <label className="input-group h-14 px-5 max-w-2xl mx-auto text-left rounded-2xl bg-white/[0.05] backdrop-blur-xl border-line-strong">
            <Search className="w-5 h-5 text-accent shrink-0" />
            <input autoFocus className="bg-transparent flex-1 outline-none text-[15px] text-ink placeholder:text-[#7C7C90]" placeholder="Search a tool: MCQ, PDF, Word, YouTube…"
              value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && matches[0]) onOpenTool(matches[0]); if (e.key === 'Escape') setQuery(''); }} aria-label="Search tools" />
            {query && <button type="button" className="btn btn-ghost btn-xs btn-icon" aria-label="Clear search" onClick={() => setQuery('')}><X /></button>}
            <span className="hidden sm:inline text-[11px] text-ink-3 border border-line rounded-md px-1.5 py-0.5">Enter</span>
          </label>
          <div className="flex flex-wrap justify-center gap-2 mt-5">
            {TOOL_CATEGORIES.map(cat => (
              <button key={cat.id} type="button" className="rounded-full border border-line bg-white/[0.045] px-3.5 py-1.5 text-[13px] text-ink-2 hover:text-ink hover:border-line-strong transition-colors" onClick={() => setQuery(cat.title)}>{cat.title}</button>
            ))}
          </div>
        </section>

        {q ? (
          <section>
            <p className="text-sm text-ink-3 mb-4">{matches.length ? `${matches.length} tool${matches.length === 1 ? '' : 's'} found · press Enter to open the first` : `No tool matches “${query}”.`}</p>
            <motion.div variants={stagger} initial="hidden" animate="visible" className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {matches.map(tool => <ToolCard key={tool.id} tool={tool} onOpen={onOpenTool} />)}
            </motion.div>
          </section>
        ) : (
          <>
            {recent.length > 0 && (
              <section className="mb-10">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-2 mb-3"><Clock className="w-4 h-4" />Continue where you left off</h2>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {recent.map(tool => (
                    <button key={tool.id} type="button" onClick={() => onOpenTool(tool)} className="panel p-3 flex items-center gap-3 text-left transition-colors hover:border-accent/45 hover:bg-surface-2">
                      <span className={`w-9 h-9 shrink-0 rounded-lg border flex items-center justify-center [&>svg]:w-4 [&>svg]:h-4 ${categoryOf(tool).tint}`}><tool.Icon /></span>
                      <span className="min-w-0"><span className="block text-sm font-semibold truncate">{tool.title}</span><span className="block text-xs text-ink-3 truncate">{categoryOf(tool).title}</span></span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Bento: the two main tools large, the rest as compact tiles */}
            <motion.section variants={stagger} initial="hidden" animate="visible" aria-label="All tools" className="grid grid-cols-2 lg:grid-cols-12 gap-3.5">
              {BENTO.map(id => TOOLS.find(t => t.id === id)).filter((t): t is ToolInfo => !!t).map((tool, i) => (
                <BentoTile key={tool.id} tool={tool} size={i === 0 ? 'hero' : i === 1 ? 'large' : 'small'} wide={i >= 5} fullOnPhone={i === 6} onOpen={onOpenTool} />
              ))}
            </motion.section>
          </>
        )}
      </main>
      <footer className="app-container py-6 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
        <span>PostFlow<span className="aurora-text"> Studio</span> PRO</span>
        <span>Exam papers · Documents · Social media</span>
      </footer>
    </div>
  );
}
