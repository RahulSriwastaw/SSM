import React, { useState, useEffect, useRef } from 'react';
import { 
  X, 
  Key, 
  ShieldCheck, 
  Sparkles, 
  CheckCircle2, 
  AlertCircle, 
  ExternalLink, 
  Loader2, 
  LogOut, 
  Lock,
  Chrome,
  HelpCircle,
  Zap,
  Info,
  Radio,
  Cpu,
  RefreshCw,
  MessageSquare,
  Bot
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { getAiSettings, saveAiSettings, clearAiCredentials, AiSettings } from '../services/aiDbService';
import { testGeminiApiKey, parseUserApiKeys } from '../services/userGeminiService';
import {
  connectStudyAiBridge,
  subscribeToExtensionStatus,
  getStoredAiProvider,
  setStoredAiProvider,
  resetStudyAiSession,
  BridgeStatus,
  AiProvider
} from '../services/studyAiBridgeService';

interface GeminiConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onProviderChange?: (provider: AiProvider) => void;
  onConnected?: () => void;
}

const PROVIDERS: { id: AiProvider; name: string; url: string; badge: string; desc: string }[] = [
  {
    id: 'claude',
    name: 'Claude (Anthropic)',
    url: 'https://claude.ai/',
    badge: 'Recommended',
    desc: 'Claude 3.7 Sonnet / 3.5 Sonnet web session. Best math, layout & LaTeX reasoning.'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek AI',
    url: 'https://chat.deepseek.com/',
    badge: 'High Accuracy',
    desc: 'DeepSeek R1 / V3 reasoning models with full Markdown/LaTeX.'
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT (OpenAI)',
    url: 'https://chatgpt.com/',
    badge: 'Free Tier',
    desc: 'GPT-4o mini / GPT-4o web chat session in browser.'
  }
];

const GeminiConnectModal: React.FC<GeminiConnectModalProps> = ({ isOpen, onClose, onConnected, onProviderChange }) => {
  const [activeTab, setActiveTab] = useState<'extension' | 'chrome_key' | 'oauth'>('extension');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clientIdInput, setClientIdInput] = useState('');
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  
  // Extension bridge state
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus>({ connected: false });
  const [selectedProvider, setSelectedProvider] = useState<AiProvider>(getStoredAiProvider());
  const [isCheckingBridge, setIsCheckingBridge] = useState(false);
  // The connect handshake outlives a quick close of the modal; never set state after unmount.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    loadSettings();
    checkBridge();
    // Live state (connecting / connected / disconnected / error) while the modal is open, so the
    // badge follows heartbeats and automatic reconnects, not only the button click.
    const unsub = subscribeToExtensionStatus(status => {
      if (mountedRef.current) setBridgeStatus(status);
    });
    return unsub;
  }, [isOpen]);

  // Idempotent: repeated clicks share one in-flight handshake inside the service.
  const checkBridge = async () => {
    setIsCheckingBridge(true);
    try {
      const status = await connectStudyAiBridge(3000);
      if (!mountedRef.current) return;
      setBridgeStatus(status);
      const stored = getStoredAiProvider();
      if (stored) {
        setSelectedProvider(stored);
      } else if (status.provider) {
        setSelectedProvider(status.provider);
      }
    } catch (e: any) {
      if (mountedRef.current) setBridgeStatus({ connected: false, state: 'error', error: e?.message || 'Bridge check failed.' });
    } finally {
      if (mountedRef.current) setIsCheckingBridge(false);
    }
  };

  const bridgeStateLabel = bridgeStatus.connected ? 'Extension Active ✓'
    : bridgeStatus.state === 'connecting' || bridgeStatus.checking ? 'Connecting…'
    : bridgeStatus.state === 'error' ? 'Extension Error'
    : bridgeStatus.manual ? 'Disconnected'
    : 'Setup Required';

  const handleProviderSelect = (provider: AiProvider) => {
    setSelectedProvider(provider);
    setStoredAiProvider(provider);
    onProviderChange?.(provider);
    setBridgeStatus(prev => ({ ...prev, provider }));
    setStatusMessage({
      type: 'success',
      text: `Active model switched to ${provider.toUpperCase()}! Extraction will run via your active ${provider.toUpperCase()} tab.`
    });
  };

  const handleResetSession = async () => {
    await resetStudyAiSession();
    await checkBridge();
    setStatusMessage({ type: 'info', text: 'Extension AI chat session reset successfully.' });
  };

  const loadSettings = async () => {
    const s = await getAiSettings();
    setSettings(s);
    if (s.apiKey) {
      setApiKeyInput(s.apiKey);
    }
    const envClientId = (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID || '';
    setClientIdInput(envClientId || localStorage.getItem('user_google_client_id') || '');
    setStatusMessage(null);
  };

  const handleSaveApiKey = async () => {
    const detected = parseUserApiKeys(apiKeyInput);
    if (detected.length === 0) {
      setStatusMessage({ type: 'error', text: 'Please enter at least one valid Claude API key (e.g. sk-ant-...).' });
      return;
    }

    setIsVerifying(true);
    setStatusMessage({
      type: 'info',
      text: detected.length > 1
        ? `Verifying ${detected.length} Claude API keys...`
        : 'Verifying with Claude (Anthropic) API...'
    });

    const verification = await testGeminiApiKey(apiKeyInput);
    setIsVerifying(false);

    if (verification.success) {
      await saveAiSettings({
        authType: 'apikey',
        apiKey: detected.join(',')
      });
      await loadSettings();
      setStatusMessage({
        type: 'success',
        text: detected.length > 1
          ? `Connected ${detected.length} Claude API keys! Automatic load-balancing & rotation is active.`
          : 'Connected successfully with Claude API! Unlimited extraction active.'
      });
      if (onConnected) onConnected();
      setTimeout(() => {
        onClose();
      }, 1200);
    } else {
      setStatusMessage({ type: 'error', text: verification.message });
    }
  };

  const handleDisconnect = async () => {
    await clearAiCredentials();
    await loadSettings();
    setApiKeyInput('');
    setStatusMessage({ type: 'info', text: 'Disconnected from Claude API. Local conversation history is retained.' });
  };

  // Google OAuth flow
  const handleGoogleOAuthLogin = () => {
    const activeClientId = clientIdInput.trim() || (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID || '';
    
    if (!activeClientId) {
      setStatusMessage({
        type: 'error',
        text: 'Please enter your Google OAuth Client ID below, or use the Extension Bridge option.'
      });
      return;
    }

    localStorage.setItem('user_google_client_id', activeClientId);

    if (typeof (window as any).google === 'undefined' || !(window as any).google?.accounts?.oauth2) {
      setStatusMessage({
        type: 'error',
        text: 'Google Identity Services script is loading. Please wait 2 seconds and try again.'
      });
      return;
    }

    try {
      const client = (window as any).google.accounts.oauth2.initTokenClient({
        client_id: activeClientId,
        scope: 'https://www.googleapis.com/auth/generative-language',
        callback: async (tokenResponse: any) => {
          if (tokenResponse && tokenResponse.access_token) {
            const expiresIn = tokenResponse.expires_in || 3599;
            await saveAiSettings({
              authType: 'oauth',
              accessToken: tokenResponse.access_token,
              tokenExpiresAt: Date.now() + expiresIn * 1000
            });
            await loadSettings();
            setStatusMessage({ type: 'success', text: 'Google Account connected successfully from Chrome!' });
            if (onConnected) onConnected();
            setTimeout(() => onClose(), 1200);
          } else {
            setStatusMessage({ type: 'error', text: 'Google authorization was cancelled or failed.' });
          }
        }
      });
      client.requestAccessToken();
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to start Google OAuth' });
    }
  };

  const isConnected = settings && settings.authType !== 'none' && (settings.apiKey || settings.accessToken);

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-[rgb(4_5_8/0.75)] backdrop-blur-[3px] z-50"
          />

          <div className="fixed inset-0 flex items-center justify-center p-4 z-50 pointer-events-none">
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 15 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 15 }}
              transition={{ type: 'spring', damping: 25, stiffness: 300 }}
              className="w-full max-w-xl bg-surface border border-line-strong rounded-2xl shadow-2xl overflow-hidden pointer-events-auto flex flex-col max-h-[92vh] overflow-y-auto custom-scrollbar"
            >
              {/* Header */}
              <div className="flex items-center justify-between p-5 border-b border-white/[0.08] bg-white/[0.02]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-accent/10 border border-accent/25 flex items-center justify-center text-accent-light ">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white font-display flex items-center gap-2">
                      Connect AI Engine
                      <span className="text-[11px] px-2 py-0.5 rounded-full font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                        Zero Token Cost
                      </span>
                    </h3>
                    <p className="text-xs text-slate-400">Extraction via the browser extension bridge</p>
                  </div>
                </div>
                <button
                  onClick={onClose}
                  className="p-2 text-slate-400 hover:text-white hover:bg-white/[0.08] rounded-xl transition-all"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Status Alert if Extension is Connected */}
              {bridgeStatus.connected ? (
                <div className="m-5 mb-0 p-3.5 bg-emerald-500/10 border border-emerald-500/25 rounded-xl flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="relative flex h-3 w-3">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                        TextExtract Pro Bridge Active ({bridgeStatus.version || 'v2.0.0'})
                        <span className="text-[11px] px-1.5 py-px bg-emerald-500/20 rounded text-emerald-300 font-mono">
                          {selectedProvider.toUpperCase()}
                        </span>
                      </p>
                      <p className="text-[11px] text-emerald-400/80">
                        Zero API keys required. Extraction runs directly in your active browser tab!
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={checkBridge}
                    disabled={isCheckingBridge}
                    className="flex items-center gap-1 px-2.5 py-1 bg-white/5 hover:bg-white/10 text-slate-300 text-xs rounded-lg border border-white/10 transition-all"
                  >
                    <RefreshCw className={`w-3 h-3 ${isCheckingBridge ? 'animate-spin' : ''}`} />
                    Ping
                  </button>
                </div>
              ) : isConnected ? (
                <div className="m-5 mb-0 p-3.5 bg-emerald-500/10 border border-emerald-500/20 rounded-xl flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                    <div>
                      <p className="text-xs font-bold text-emerald-300">
                        Claude API Connected (Personal API Key)
                      </p>
                      <p className="text-[11px] text-emerald-400/80">Direct Claude API mode is currently active.</p>
                    </div>
                  </div>
                  <button
                    onClick={handleDisconnect}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-bold rounded-lg border border-rose-500/20 transition-all"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Disconnect
                  </button>
                </div>
              ) : null}

              {/* Body */}
              <div className="p-5 space-y-4">
                {/* Personal API keys are switched off, so there is no "Claude API Key" tab:
                    only the browser-extension bridge can be connected here. */}

                {/* Tab 1: Extension Bridge (Free Unlimited) */}
                {activeTab === 'extension' && (
                  <div className="space-y-4">
                    <div className="p-3.5 bg-white/[0.04] border border-white/[0.08] rounded-xl space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 text-xs font-bold text-white">
                          <Zap className="w-4 h-4 text-accent-light" />
                          <span>Choose Your Browser AI Provider:</span>
                        </div>
                        <span className="text-[11px] text-slate-400">Zero tokens consumed</span>
                      </div>

                      {/* Providers grid */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {PROVIDERS.map((p) => {
                          const isSelected = selectedProvider === p.id;
                          const isOpenTab = bridgeStatus.openProviders?.includes(p.id);
                          return (
                            <div
                              key={p.id}
                              onClick={() => handleProviderSelect(p.id)}
                              className={`p-3.5 rounded-xl border cursor-pointer transition-all ${
                                isSelected
                                  ? 'bg-accent/10 border-accent text-white shadow-lg ring-1 ring-accent/40'
                                  : 'bg-white/[0.02] border-white/[0.06] text-slate-300 hover:bg-white/[0.05] hover:border-white/[0.15]'
                              }`}
                            >
                              <div className="flex items-center justify-between mb-1.5">
                                <span className="text-xs font-bold flex items-center gap-1.5">
                                  <span className={`w-2.5 h-2.5 rounded-full ${isSelected ? 'bg-accent shadow-sm ' : isOpenTab ? 'bg-emerald-400' : 'bg-slate-500'}`} />
                                  {p.name}
                                </span>
                                <div className="flex items-center gap-1">
                                  {isOpenTab ? (
                                    <span className="text-[11px] px-1.5 py-0.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-full font-bold flex items-center gap-1">
                                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                                      Tab Open ✓
                                    </span>
                                  ) : (
                                    <span className="text-[11px] px-1.5 py-0.5 bg-white/10 rounded font-medium text-slate-400">
                                      {p.badge}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <p className="text-[11px] text-slate-400 leading-tight">
                                {p.desc}
                              </p>
                              <div className="mt-2.5 pt-2 border-t border-white/[0.06] flex items-center justify-between text-[11px]">
                                <a
                                  href={p.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="text-accent-light hover:underline flex items-center gap-1 font-semibold"
                                >
                                  Open {p.name}
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                                {isSelected ? (
                                  <span className="text-emerald-400 font-bold flex items-center gap-1">
                                    <CheckCircle2 className="w-3.5 h-3.5" /> Active Model
                                  </span>
                                ) : (
                                  <span className="text-slate-400 hover:text-white font-medium text-[11px]">
                                    Click to Switch →
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Manual distribution notice (no public download) */}
                    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-3 bg-accent/10 border border-accent/30 rounded-xl gap-2">
                      <div>
                        <p className="text-xs font-bold text-white flex items-center gap-1.5">
                          <Bot className="w-4 h-4 text-accent-light" />
                          TextExtract Pro Bridge Extension
                        </p>
                        <p className="text-[11px] text-slate-300">
                          This extension is not available for public download. Get the extension file from our team, then follow the steps below.
                        </p>
                      </div>
                    </div>

                    {/* How to load extension guide */}
                    <div className="p-3.5 bg-white/[0.02] border border-white/[0.06] rounded-xl space-y-2">
                      <div className="flex items-center justify-between text-xs font-bold text-white">
                        <span className="flex items-center gap-1.5">
                          <Bot className="w-4 h-4 text-emerald-400" />
                          How to load TextExtract Pro Bridge Extension:
                        </span>
                        <span className={`text-[11px] px-2 py-0.5 rounded font-bold ${
                          bridgeStatus.connected
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : bridgeStatus.state === 'error'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-amber-500/20 text-amber-300'
                        }`}>
                          {bridgeStateLabel}
                        </span>
                      </div>
                      {!bridgeStatus.connected && bridgeStatus.error && (
                        <p className="text-[11px] text-rose-300/90 bg-rose-500/10 border border-rose-500/20 rounded-lg px-2.5 py-1.5" role="alert">
                          {bridgeStatus.error}
                        </p>
                      )}

                      <ol className="text-[11px] text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
                        <li>
                          <strong>Extract / unzip</strong> the <code className="px-1.5 py-0.5 bg-white/10 rounded text-white font-mono">textextract-pro-bridge</code> extension file you received from our team.
                        </li>
                        <li>
                          Open <code className="px-1.5 py-0.5 bg-white/10 rounded text-accent-light font-mono">chrome://extensions</code> in Chrome and turn on <strong>Developer mode</strong> (top right).
                        </li>
                        <li>
                          Click <strong>Load unpacked</strong> and select the <code className="px-1.5 py-0.5 bg-white/10 rounded text-white font-mono">textextract-pro-bridge</code> folder.
                        </li>
                        <li>
                          Browser me apne pasandeeda model ka tab logged-in open rakhein (<a href={PROVIDERS.find(p => p.id === selectedProvider)?.url} target="_blank" rel="noreferrer" className="text-accent-light underline font-bold">{PROVIDERS.find(p => p.id === selectedProvider)?.name}</a>).
                        </li>
                      </ol>

                      <div className="pt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={checkBridge}
                          disabled={isCheckingBridge}
                          className="flex-1 flex items-center justify-center gap-2 py-2 bg-white/[0.08] hover:bg-white/[0.12] border border-white/[0.1] text-white rounded-xl text-xs font-bold transition-all"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isCheckingBridge ? 'animate-spin' : ''}`} />
                          {isCheckingBridge ? 'Checking Extension...' : 'Test / Check Extension Connection'}
                        </button>
                        <button
                          type="button"
                          onClick={handleResetSession}
                          className="px-3 py-2 bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-slate-300 rounded-xl text-xs font-semibold transition-all"
                          title="Clear active chat thread"
                        >
                          Reset Session
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab 2: Anthropic Claude API Key */}
                {activeTab === 'chrome_key' && (
                  <div className="space-y-3.5">
                    <div className="p-3.5 bg-white/[0.04] border border-white/[0.08] rounded-xl space-y-2.5">
                      <div className="flex items-center gap-2 text-xs font-bold text-white">
                        <Zap className="w-4 h-4 text-accent-light" />
                        <span>Need an Anthropic Claude API key?</span>
                      </div>
                      <p className="text-[11px] text-slate-300 leading-relaxed">
                        Use the button below to create a Claude API key in the Anthropic Console, then paste it here.
                      </p>
                      <a
                        href="https://console.anthropic.com/settings/keys"
                        target="_blank"
                        rel="noreferrer"
                        className="w-full flex items-center justify-center gap-2 py-2.5 bg-white/[0.08] hover:bg-white/[0.12] border border-accent/40 hover:border-accent text-accent-light hover:text-white rounded-xl text-xs font-bold transition-all shadow"
                      >
                        <span>🔗 Open Anthropic Console & Copy Claude Key</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-bold text-slate-200">
                        <label className="flex items-center gap-2">
                          <span>Paste Claude API Key(s):</span>
                          {parseUserApiKeys(apiKeyInput).length > 1 && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold border border-emerald-500/30 flex items-center gap-1">
                              ⚡ {parseUserApiKeys(apiKeyInput).length} Keys (Auto-Rotating)
                            </span>
                          )}
                        </label>
                        <span className="text-[11px] text-slate-400 font-normal">Comma or newline separated</span>
                      </div>
                      <textarea
                        rows={3}
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                        placeholder="Paste Claude API key(s) (e.g. sk-ant-api03-...):&#10;sk-ant-..., sk-ant-..."
                        className="w-full px-3.5 py-2.5 bg-white/[0.04] border border-white/[0.1] focus:border-accent rounded-xl text-white text-xs placeholder:text-slate-500 outline-none transition-all font-mono resize-y"
                      />
                      <p className="text-[11px] text-slate-400">
                        Claude 3.7 / 3.5 Sonnet direct API mode. Adding several keys turns on load balancing and automatic rotation.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={handleSaveApiKey}
                      disabled={isVerifying || !apiKeyInput.trim()}
                      className="w-full flex items-center justify-center gap-2 py-2.5 bg-accent text-on-accent rounded-xl text-xs font-bold hover:shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isVerifying ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Testing Connection with Claude API...
                        </>
                      ) : (
                        'Connect & Save Claude Key'
                      )}
                    </button>
                  </div>
                )}

                {/* Tab 3: Google OAuth / One-Tap */}
                {activeTab === 'oauth' && (
                  <div className="space-y-3.5">
                    <p className="text-xs text-slate-300 leading-relaxed">
                      Connect your Chrome account directly through the Google OAuth consent dialog:
                    </p>

                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-300 flex items-center justify-between">
                        <span>Google OAuth Client ID:</span>
                        <a 
                          href="https://console.cloud.google.com/apis/credentials" 
                          target="_blank" 
                          rel="noreferrer"
                          className="text-[11px] text-accent-light hover:underline flex items-center gap-1 font-normal"
                        >
                          Google Cloud Console
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </label>
                      <input
                        type="text"
                        value={clientIdInput}
                        onChange={(e) => setClientIdInput(e.target.value)}
                        placeholder="e.g. 123456789-abc.apps.googleusercontent.com"
                        className="w-full px-3.5 py-2.5 bg-white/[0.04] border border-white/[0.1] focus:border-accent rounded-xl text-white text-xs placeholder:text-slate-500 outline-none transition-all font-mono text-[11px]"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={handleGoogleOAuthLogin}
                      className="w-full flex items-center justify-center gap-3 py-2.5 bg-white hover:bg-slate-100 text-slate-900 rounded-xl text-xs font-bold transition-all shadow-md"
                    >
                      <svg className="w-4 h-4" viewBox="0 0 24 24">
                        <path
                          fill="#4285F4"
                          d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.33 24 12 24z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.25C.45 8.18 0 9.99 0 12s.45 3.82 1.25 5.42l4.03-3.15z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
                        />
                      </svg>
                      Sign in with Chrome Google Account
                    </button>
                  </div>
                )}

                {/* Status Messages */}
                {statusMessage && (
                  <div
                    className={`p-3 rounded-xl text-xs flex items-start gap-2 border ${
                      statusMessage.type === 'success'
                        ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
                        : statusMessage.type === 'error'
                        ? 'bg-rose-500/10 border-rose-500/20 text-rose-300'
                        : 'bg-blue-500/10 border-blue-500/20 text-blue-300'
                    }`}
                  >
                    {statusMessage.type === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />}
                    {statusMessage.type === 'error' && <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />}
                    <span>{statusMessage.text}</span>
                  </div>
                )}

                {/* Privacy & Security Guarantee */}
                <div className="pt-2 border-t border-white/[0.06] flex items-center gap-2 text-[11px] text-slate-400">
                  <Lock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>
                    <strong>100% Client-Side Privacy:</strong> Extension and credentials operate entirely within your local browser. Zero cost, zero server quota.
                  </span>
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
};

export default GeminiConnectModal;
