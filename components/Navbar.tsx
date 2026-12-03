import React, { useState, useEffect, useContext, useRef } from 'react';
import { Sparkles, History, Zap, FileSpreadsheet, LayoutGrid, Gauge, Coins, ChevronDown, ChevronRight, MoreHorizontal, Home } from 'lucide-react';
import { TOOLS, TOOL_CATEGORIES, toolById, type ToolInfo } from './toolCatalog';
import { formatPlanTokens } from '../services/apiClient';
import { UserStatusContext } from '../App';
import { subscribeToExtensionStatus, pingStudyAiExtension, BridgeStatus } from '../services/studyAiBridgeService';
import GeminiConnectModal from './GeminiConnectModal';
import AiHistoryDrawer from './AiHistoryDrawer';
import MocktestStudioModal from './MocktestStudioModal';
import LoginButton from './LoginButton';

type NavTool = 'landing' | 'tools' | 'text-converter' | 'mcq-extractor' | 'qa-stitcher' | 'design-studio' | 'social-manager';

/** Closes a popover on outside click or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, close]);
  return ref;
}

/** One menu for every tool, grouped the same way as the home page. */
function ToolsMenu({ activeTool, onOpen }: { activeTool: NavTool; onOpen: (tool: ToolInfo) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  return (
    <div className="relative" ref={ref}>
      <button type="button" className={`btn btn-sm ${open ? 'btn-secondary' : 'btn-ghost'}`} aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(v => !v)}>
        <LayoutGrid /><span className="hidden sm:inline">Tools</span><ChevronDown className={`hidden sm:block transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div role="menu" className="fixed sm:absolute left-3 right-3 sm:left-0 sm:right-auto top-16 sm:top-full sm:mt-3 sm:w-[min(92vw,760px)] max-h-[calc(100vh-5rem)] overflow-y-auto card bg-[#0F0F17]/95 p-3 shadow-[var(--shadow-popover)] grid sm:grid-cols-3 gap-3">
          {TOOL_CATEGORIES.map(cat => (
            <div key={cat.id} className="min-w-0">
              <p className="px-2 pt-1 pb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-3">{cat.title}</p>
              <div className="space-y-0.5">
                {TOOLS.filter(t => t.category === cat.id).map(tool => (
                  <button key={tool.id} type="button" role="menuitem" onClick={() => { setOpen(false); onOpen(tool); }}
                    className={`w-full text-left flex gap-2.5 p-2 rounded-lg transition-colors hover:bg-surface-3 ${activeTool === tool.id ? 'bg-surface-2' : ''}`}>
                    <span className={`w-8 h-8 shrink-0 rounded-lg border flex items-center justify-center [&>svg]:w-4 [&>svg]:h-4 ${cat.tint}`}><tool.Icon /></span>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-semibold text-ink">{tool.title}</span>
                      <span className="block text-[11.5px] leading-snug text-ink-3 line-clamp-2">{tool.desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Secondary utilities that used to crowd the header. */
function MoreMenu({ onStudio, onHistory }: { onStudio: () => void; onHistory: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const item = 'w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink [&>svg]:w-4 [&>svg]:h-4';
  return (
    <div className="relative" ref={ref}>
      <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="More" title="More" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(v => !v)}><MoreHorizontal /></button>
      {open && (
        <div role="menu" className="absolute right-0 top-full mt-2 w-60 card p-1.5 shadow-[var(--shadow-popover)]">
          <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onStudio(); }}><FileSpreadsheet />MockTest Studio <span className="ml-auto text-[11px] text-ink-3">CSV editor</span></button>
          <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onHistory(); }}><History />AI history</button>
        </div>
      )}
    </div>
  );
}

interface NavbarProps {
  totalKeys?: number;
  activeTool?: NavTool;
  onSelectTool?: (tool: NavTool) => void;
}

const Navbar: React.FC<NavbarProps> = ({ 
  totalKeys = 23,
  activeTool = 'landing',
  onSelectTool
}) => {
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus>({ connected: false });
  const [showConnectModal, setShowConnectModal] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showMocktestStudio, setShowMocktestStudio] = useState(false);

  useEffect(() => {
    refreshAuth();
    const unsub = subscribeToExtensionStatus((status) => {
      setBridgeStatus(status);
    });
    pingStudyAiExtension().catch(() => {});
    return () => unsub();
  }, []);

  const refreshAuth = () => { pingStudyAiExtension().catch(() => {}); };
  const current = toolById(activeTool);
  const openTool = (tool: ToolInfo) => { if (tool.href) window.location.href = tool.href; else onSelectTool?.(tool.id as NavTool); };

  return (
    <>
      <nav className="fixed top-2 left-0 right-0 mx-auto w-[calc(100%-1.5rem)] max-w-[1400px] z-50 rounded-full bg-[#0B0B12]/70 backdrop-blur-xl border border-line shadow-[0_8px_30px_rgb(0_0_0/0.35)]">
        <div className="px-3 sm:px-4">
          <div className="flex justify-between items-center h-11 gap-1.5 sm:gap-3">
            {/* Logo & Brand */}
            <button
              type="button"
              className="flex items-center gap-2.5 select-none shrink-0 rounded-lg"
              onClick={() => onSelectTool?.('landing')}
              title="Back to Home"
            >
              <span className="w-7 h-7 rounded-lg aurora-bg flex items-center justify-center">
                <Sparkles className="w-3.5 h-3.5 text-on-accent" />
              </span>
              <span className="hidden md:flex items-center gap-1.5">
                <span className="text-ink font-bold text-base tracking-tight font-display">
                  PostFlow<span className="aurora-text"> Studio</span>
                </span>
                <span className="badge badge-accent h-5 px-1.5 text-[10.5px] tracking-wider">PRO</span>
              </span>
            </button>

            {/* Navigation: Home, one grouped Tools menu, and where you are now */}
            <div className="flex items-center gap-1 min-w-0 flex-1">
              <div className="toolbar-divider mx-1 hidden sm:block" />
              <button type="button" className={`btn btn-sm ${activeTool === 'landing' || activeTool === 'tools' ? 'btn-secondary' : 'btn-ghost'}`} onClick={() => onSelectTool?.('landing')} title="Home">
                <Home /><span className="hidden sm:inline">Home</span>
              </button>
              <ToolsMenu activeTool={activeTool} onOpen={openTool} />
              {current && (
                <span className="hidden sm:flex items-center gap-1.5 min-w-0 text-[13px] font-semibold text-ink">
                  <ChevronRight className="w-4 h-4 text-ink-3 shrink-0" />
                  <current.Icon className="w-4 h-4 text-accent shrink-0" />
                  <span className="truncate hidden md:inline">{current.title}</span>
                </span>
              )}
            </div>

            {/* Status & utilities */}
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              {bridgeStatus.connected ? (
                <button
                  type="button"
                  onClick={() => setShowConnectModal(true)}
                  title={`TextExtract Pro Bridge Active: ${(bridgeStatus.provider || 'AI').toUpperCase()} selected${bridgeStatus.openProviders?.length ? ` • Open tabs: ${bridgeStatus.openProviders.join(', ').toUpperCase()}` : ''} - Click to configure / switch model`}
                  className="badge badge-success h-8 px-3 rounded-lg cursor-pointer hover:bg-emerald-500/20"
                >
                  <span className="dot text-emerald-400" />
                  <span>{(bridgeStatus.provider || 'AI').charAt(0).toUpperCase() + (bridgeStatus.provider || 'AI').slice(1)}</span>
                  <span className="hidden xl:inline text-emerald-300/70 font-medium">· Bridge</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowConnectModal(true)}
                  title="Connect the browser extension bridge"
                  className="btn btn-secondary btn-sm"
                >
                  <Zap className="text-accent" />
                  <span className="hidden lg:inline">Connect Bridge</span><span className="hidden sm:inline lg:hidden">Bridge</span>
                </button>
              )}

              <MoreMenu onStudio={() => setShowMocktestStudio(true)} onHistory={() => setShowHistoryDrawer(true)} />
              <div className="toolbar-divider mx-1 hidden sm:block" />

              {/* Token balance sits right beside the profile */}
              <UsageIndicator />
              <LoginButton />
            </div>
          </div>
        </div>
      </nav>

      {/* Modals */}
      <GeminiConnectModal
        isOpen={showConnectModal}
        onClose={() => {
          setShowConnectModal(false);
          refreshAuth();
        }}
        onConnected={() => {
          setShowConnectModal(false);
          refreshAuth();
        }}
      />

      <AiHistoryDrawer
        isOpen={showHistoryDrawer}
        onClose={() => setShowHistoryDrawer(false)}
        activeTool={activeTool}
        onSelectTool={onSelectTool}
        onSelectConversionItem={() => {
          onSelectTool?.('text-converter');
        }}
      />

      <MocktestStudioModal
        isOpen={showMocktestStudio}
        onClose={() => setShowMocktestStudio(false)}
      />
    </>
  );
};

/** Small "used / limit" indicator shown when a daily limit applies. */
function UsageIndicator() {
  const status = useContext(UserStatusContext);
  if (status?.plan) {
    const { name, tokens, used, expiresAt } = status.plan;
    const left = Math.max(0, tokens - used);
    const low = tokens > 0 && left / tokens <= 0.2;
    const days = expiresAt ? Math.ceil((Date.parse(expiresAt) - Date.now()) / 86400000) : null;
    return (
      <div className="flex items-center gap-1.5 h-8 text-[11px] text-ink-2 px-2 rounded-full bg-white/[0.05] border border-line whitespace-nowrap"
        title={`${name} plan: ${formatPlanTokens(used)} of ${formatPlanTokens(tokens)} tokens used${expiresAt ? `, valid till ${new Date(expiresAt).toLocaleDateString()}` : ''}`}>
        <Coins size={13} className={low ? 'text-orange-400' : 'text-accent'} />
        <span className={low ? 'text-orange-400 font-bold' : 'font-bold'}>
          {formatPlanTokens(left)}<span className="hidden md:inline font-medium"> tokens left</span>
        </span>
        {days != null && days <= 7 && <span className="text-orange-400 font-bold">· {Math.max(days, 0)}d</span>}
      </div>
    );
  }
  // Signed in but no plan yet: say so, instead of showing nothing beside the profile
  if (status && status.daily_limit == null) {
    return (
      <div className="flex items-center gap-1.5 h-8 text-[11px] text-ink-3 px-2 rounded-lg bg-surface-2 border border-line whitespace-nowrap"
        title="No plan is active on your account. Ask the admin to activate one.">
        <Coins size={13} />
        <span className="font-bold">No plan</span>
      </div>
    );
  }
  if (!status || status.daily_limit == null) return null;
  const pct = status.daily_limit > 0 ? Math.min(100, Math.round(status.used / status.daily_limit * 100)) : 0;
  const isHigh = pct >= 80;
  return (
    <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-ink-3 px-2 py-1 rounded-lg bg-surface-2 border border-line" title={`Server-key requests today: ${status.used} / ${status.daily_limit}`}>
      <Gauge size={13} className={isHigh ? 'text-orange-400' : 'text-ink-3'} />
      <span className={isHigh ? 'text-orange-400 font-bold' : ''}>{status.used}/{status.daily_limit}</span>
    </div>
  );
}

export default Navbar;
