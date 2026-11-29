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
      className="group card p-5 h-full w-full text-left flex flex-col transition-colors hover:border-accent/45 hover:bg-surface-2">
      <div className="flex items-start justify-between gap-3 mb-4">
        <span className={`w-11 h-11 rounded-xl border flex items-center justify-center [&>svg]:w-5 [&>svg]:h-5 ${cat.tint}`}><tool.Icon /></span>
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

/** Signed-in home: find a tool fast, reopen recent ones, browse by category. */
export default function HomePage({ userName, onOpenTool }: { userName?: string | null; onOpenTool: (tool: ToolInfo) => void }) {
  const [query, setQuery] = useState('');
  const recent = useMemo(recentTools, []);
  const q = query.trim().toLowerCase();
  const matches = q ? TOOLS.filter(t => `${t.title} ${t.desc} ${t.keywords} ${categoryOf(t).title}`.toLowerCase().includes(q)) : TOOLS;
  const first = userName?.split(' ')[0];

  return (
    <div className="min-h-screen bg-canvas text-ink relative overflow-hidden">
      <div className="absolute -top-48 left-1/2 -translate-x-1/2 w-[1000px] h-[480px] rounded-full bg-accent/[0.06] blur-[120px] pointer-events-none" />
      <main className="app-container relative pt-24 pb-16">
        {/* Greeting + search */}
        <section className="max-w-3xl mx-auto text-center mb-10">
          <p className="page-eyebrow mb-3">{greeting()}{first ? `, ${first}` : ''}</p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight mb-3">What would you like to do today?</h1>
          <p className="text-ink-3 mb-7">{TOOLS.length} tools for exam papers, documents and social media, all in one workspace.</p>
          <label className="input-group h-12 px-4 max-w-xl mx-auto text-left">
            <Search className="w-5 h-5 text-ink-3 shrink-0" />
            <input autoFocus className="bg-transparent flex-1 outline-none text-[15px] text-ink placeholder:text-[#6B7385]" placeholder="Search tools: MCQ, PDF, Word, YouTube…"
              value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && matches[0]) onOpenTool(matches[0]); if (e.key === 'Escape') setQuery(''); }} aria-label="Search tools" />
            {query && <button type="button" className="btn btn-ghost btn-xs btn-icon" aria-label="Clear search" onClick={() => setQuery('')}><X /></button>}
          </label>
          <div className="flex flex-wrap justify-center gap-2 mt-4">
            {TOOL_CATEGORIES.map(cat => (
              <a key={cat.id} href={`#${cat.id}`} className={`badge h-7 px-3 border ${cat.tint}`} onClick={() => setQuery('')}>{cat.title}</a>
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

            {TOOL_CATEGORIES.map(cat => (
              <section key={cat.id} id={cat.id} className="mb-10 scroll-mt-20">
                <div className="flex items-end justify-between gap-3 mb-4 pb-3 border-b border-line">
                  <div>
                    <h2 className="font-display text-xl font-bold tracking-tight">{cat.title}</h2>
                    <p className="text-sm text-ink-3 mt-0.5">{cat.desc}</p>
                  </div>
                  <span className="text-xs text-ink-3">{(n => `${n} tool${n === 1 ? '' : 's'}`)(TOOLS.filter(t => t.category === cat.id).length)}</span>
                </div>
                <motion.div variants={stagger} initial="hidden" whileInView="visible" viewport={{ once: true, margin: '-40px' }} className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {TOOLS.filter(t => t.category === cat.id).map(tool => <ToolCard key={tool.id} tool={tool} onOpen={onOpenTool} />)}
                </motion.div>
              </section>
            ))}
          </>
        )}
      </main>
      <footer className="app-container py-6 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
        <span>Text<span className="text-accent">Extract</span> PRO</span>
        <span>Exam papers · Documents · Social media</span>
      </footer>
    </div>
  );
}
