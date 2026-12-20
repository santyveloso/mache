import { APP_NAME, APP_SLUG, DEFAULT_SERVER_PORT } from '@shared/constants';
import {
  FolderOutput,
  Presentation,
  Check,
  Copy,
  Moon,
  PanelLeft,
  PanelRight,
  PlugZap,
  Sparkles,
  Sun,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useCanvasStore } from '../store/canvasStore';
import { MacheLogo } from './Logos';
import { ReviewPill } from './ReviewQueue';

interface TopBarProps {
  onFit: () => void;
}

export function TopBar({ onFit }: TopBarProps) {
  const {
    name,
    workspaceDir,
    connected,
    viewport,
    leftOpen,
    rightOpen,
    darkMode,
    logoId,
    activity,
    toggleLeft,
    toggleRight,
    toggleDarkMode,
    setLogoModalOpen,
    setTasteModalOpen,
    renameCanvas,
    setViewport,
  } = useCanvasStore();

  const [draftName, setDraftName] = useState(name);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpTab, setMcpTab] = useState<'mcp' | 'ai'>('mcp');

  useEffect(() => {
    setDraftName(name);
  }, [name]);
  const [copied, setCopied] = useState(false);
  const [aiProvider, setAiProvider] = useState<
    | 'command-code-cli'
    | 'opencode-cli'
    | 'claude-cli'
    | 'gemini-cli'
    | 'codex-cli'
    | 'anthropic'
    | 'openai'
    | 'gemini'
    | 'openrouter'
  >('command-code-cli');
  const [aiModel, setAiModel] = useState('deepseek/deepseek-v4.1-flash');
  const [aiKey, setAiKey] = useState('');
  const [aiDefaults, setAiDefaults] = useState<Record<string, string>>({});
  const [aiConfigured, setAiConfigured] = useState(false);
  const [aiSaved, setAiSaved] = useState(false);
  const [perfSummary, setPerfSummary] = useState<
    Record<string, { runs: number; avgTotalMs: number; avgFirstByteMs: number | null }>
  >({});
  const isCli = aiProvider.endsWith('-cli');

  useEffect(() => {
    if (!mcpOpen) return;
    api
      .getAiConfig()
      .then((cfg) => {
        setAiConfigured(cfg.configured);
        setAiDefaults(cfg.defaults ?? {});
        if (cfg.provider) setAiProvider(cfg.provider);
        if (cfg.model) setAiModel(cfg.model);
      })
      .catch(() => undefined);
    api
      .getAiPerf()
      .then((p) => setPerfSummary(p.summary ?? {}))
      .catch(() => undefined);
  }, [mcpOpen]);

  const handleSaveAi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isCli && !aiKey.trim()) return;
    const saved = await api.saveAiConfig({
      provider: aiProvider,
      model: aiModel,
      ...(aiKey.trim() ? { apiKey: aiKey.trim() } : {}),
    });
    setAiConfigured(saved.configured);
    setAiKey('');
    setAiSaved(true);
    window.setTimeout(() => setAiSaved(false), 2000);
  };

  const mcpUrl = `http://localhost:${DEFAULT_SERVER_PORT}/mcp`;
  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        [APP_SLUG]: { type: 'http', url: mcpUrl },
      },
    },
    null,
    2,
  );

  const handleCopy = async () => {
    await navigator.clipboard.writeText(mcpConfig);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const pill = darkMode
    ? 'border-white/10 bg-[#181817]/88 text-neutral-100 shadow-[0_2px_12px_rgba(0,0,0,0.35)]'
    : 'border-black/8 bg-white/88 text-neutral-900 shadow-[0_2px_12px_rgba(0,0,0,0.06)]';

  const iconBtn = (active = false) =>
    `flex h-8 w-8 items-center justify-center rounded-xl transition-colors duration-150 ${
      active
        ? darkMode
          ? 'bg-white/12 text-white'
          : 'bg-black/7 text-neutral-900'
        : darkMode
          ? 'text-neutral-400 hover:bg-white/8 hover:text-neutral-100'
          : 'text-neutral-500 hover:bg-black/5 hover:text-neutral-900'
    }`;

  const commitName = () => {
    const cleaned = draftName.trim() || 'Untitled Canvas';
    setDraftName(cleaned);
    if (cleaned !== name) renameCanvas(cleaned);
  };

  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex items-start justify-between p-3.5">
      {/* Left pill */}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        className={`pointer-events-auto flex items-center gap-1.5 rounded-2xl border px-2 py-2 backdrop-blur-xl ${pill}`}
      >
        <button type="button" onClick={toggleLeft} title="Toggle sidebar" className={iconBtn(leftOpen)}>
          <PanelLeft className="h-[17px] w-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => setLogoModalOpen(true)}
          title="Click to switch between 5 logo designs"
          className={`mx-0.5 flex items-center gap-2 rounded-xl px-2 py-1 transition-colors ${
            darkMode ? 'hover:bg-white/8' : 'hover:bg-black/5'
          }`}
        >
          <MacheLogo id={logoId} size={20} />
          <span className="text-[13px] font-semibold tracking-tight">{APP_NAME}</span>
        </button>

        <span className={darkMode ? 'text-white/20' : 'text-black/15'}>/</span>

        <input
          type="text"
          value={draftName}
          autoComplete="off"
          data-1p-ignore="true"
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitName();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              setDraftName(name);
              e.currentTarget.blur();
            }
          }}
          aria-label="Canvas name"
          className={`w-44 rounded-lg bg-transparent px-2 py-1 text-[13px] font-medium outline-none transition-colors ${
            darkMode
              ? 'text-neutral-200 hover:bg-white/8 focus:bg-black/40 focus:text-white'
              : 'text-neutral-700 hover:bg-black/5 focus:bg-white focus:text-neutral-900 focus:ring-1 focus:ring-black/15'
          }`}
        />
      </motion.div>

      {/* Center activity toast */}
      <AnimatePresence>
        {activity && (
          <motion.div
            key={activity.timestamp}
            initial={{ opacity: 0, y: -12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 460, damping: 32 }}
            className="pointer-events-auto flex items-center gap-2 rounded-full border border-emerald-400/25 bg-[#151514]/95 px-3.5 py-1.5 text-xs text-white shadow-xl backdrop-blur-md"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
            <span className="font-mono text-[11px] text-emerald-300">{activity.tool}</span>
            <span className="text-neutral-200">{activity.summary}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Right pill */}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        className={`pointer-events-auto relative flex items-center gap-1.5 rounded-2xl border px-2 py-2 backdrop-blur-xl ${pill}`}
      >
        <ReviewPill />
        <button
          type="button"
          onClick={() => useCanvasStore.getState().setOverlay('present')}
          title="Present the clickable prototype (P)"
          className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
            darkMode ? 'text-neutral-300 hover:bg-white/10' : 'text-neutral-600 hover:bg-black/6'
          }`}
        >
          <Presentation className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => useCanvasStore.getState().setOverlay('ship')}
          title="Ship screens as code"
          className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
            darkMode ? 'bg-white text-neutral-900 hover:bg-neutral-200' : 'bg-neutral-900 text-white hover:bg-neutral-700'
          }`}
        >
          <FolderOutput className="h-4 w-4" />
          Ship
        </button>
        <button
          type="button"
          onClick={() => setTasteModalOpen(true)}
          title="Extract Taste"
          className="flex items-center gap-1.5 rounded-xl bg-[#d94e28]/12 px-3 py-1.5 text-[13px] font-medium whitespace-nowrap text-[#d94e28] transition-colors hover:bg-[#d94e28]/20"
        >
          <Sparkles className="h-4 w-4" />
          <span className="hidden xl:inline">Extract Taste</span>
        </button>

        <div className={`mx-0.5 h-5 w-px ${darkMode ? 'bg-white/10' : 'bg-black/10'}`} />

        <button
          type="button"
          onClick={() => setViewport((v) => ({ ...v, zoom: 1 }), true)}
          onDoubleClick={onFit}
          title="Click: 100% · Double-click: Fit"
          className={`tabular-nums rounded-xl px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
            darkMode
              ? 'text-neutral-300 hover:bg-white/8 hover:text-white'
              : 'text-neutral-600 hover:bg-black/5 hover:text-neutral-900'
          }`}
        >
          {Math.round(viewport.zoom * 100)}%
        </button>

        <button
          type="button"
          onClick={toggleDarkMode}
          title={darkMode ? 'Switch to Paper Light' : 'Switch to Graphite Dark'}
          className={iconBtn(false)}
        >
          {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <button
          type="button"
          onClick={() => setMcpOpen((v) => !v)}
          className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[13px] font-medium transition-colors ${
            darkMode
              ? 'bg-neutral-100 text-neutral-900 hover:bg-white'
              : 'bg-neutral-900 text-white hover:bg-neutral-800'
          }`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${connected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
          <PlugZap className="h-4 w-4" />
          MCP
        </button>

        <button type="button" onClick={toggleRight} title="Toggle inspector" className={iconBtn(rightOpen)}>
          <PanelRight className="h-[17px] w-[17px]" />
        </button>

        <AnimatePresence>
          {mcpOpen && (
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: -6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: -6 }}
              transition={{ type: 'spring', stiffness: 480, damping: 34 }}
              className={`absolute top-15 right-0 w-[400px] origin-top-right rounded-2xl border p-4 shadow-2xl ${
                darkMode
                  ? 'border-white/10 bg-[#181817] text-neutral-100'
                  : 'border-black/10 bg-white text-neutral-900'
              }`}
            >
              <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-black/5 p-0.5 dark:bg-white/6">
                {(['mcp', 'ai'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setMcpTab(t)}
                    className={`rounded-lg py-1 text-[11px] font-medium transition ${
                      mcpTab === t
                        ? darkMode
                          ? 'bg-neutral-100 text-neutral-900'
                          : 'bg-white text-neutral-900 shadow-2xs'
                        : 'text-neutral-400 hover:text-neutral-600'
                    }`}
                  >
                    {t === 'mcp' ? 'MCP Server' : `Built-in AI${aiConfigured ? ' · On' : ''}`}
                  </button>
                ))}
              </div>

              {mcpTab === 'mcp' ? (
                <>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-semibold">Connect an MCP Agent</h3>
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
                      {connected ? '16 tools live' : 'Reconnecting…'}
                    </span>
                  </div>
                  <p className={`mb-3 text-xs leading-relaxed ${darkMode ? 'text-neutral-400' : 'text-neutral-500'}`}>
                    Works with Claude Code, Cursor, Codex, OpenCode &amp; Antigravity. Includes{' '}
                    <code className="font-mono text-[10px]">get_pending_feedback</code>,{' '}
                    <code className="font-mono text-[10px]">screenshot_frame</code> &amp;{' '}
                    <code className="font-mono text-[10px]">extract_taste</code>.
                  </p>
                  <div className="relative">
                    <pre className="overflow-x-auto rounded-xl bg-[#0e0e0d] p-3 font-mono text-[11px] leading-relaxed text-neutral-100">
                      {mcpConfig}
                    </pre>
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="absolute top-2 right-2 flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[10px] font-medium text-white transition hover:bg-white/20"
                    >
                      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  {workspaceDir && (
                    <p className="mt-3 truncate font-mono text-[10px] text-neutral-500" title={workspaceDir}>
                      Files: {workspaceDir}
                    </p>
                  )}
                </>
              ) : (
                <form onSubmit={handleSaveAi} className="space-y-3">
                  <p className={`text-xs leading-relaxed ${darkMode ? 'text-neutral-400' : 'text-neutral-500'}`}>
                    Optional: add your own API key to run canvas annotations directly with{' '}
                    <strong>Run AI</strong>. Stored locally in <code className="font-mono text-[10px]">.mache-ai.json</code> (gitignored).
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block text-[10px] font-medium text-neutral-400 uppercase">Provider</span>
                      <select
                        value={aiProvider}
                        onChange={(e) => {
                          const p = e.target.value as typeof aiProvider;
                          setAiProvider(p);
                          if (aiDefaults[p]) setAiModel(aiDefaults[p]);
                        }}
                        className={`w-full rounded-lg border px-2 py-1.5 text-xs outline-none ${
                          darkMode ? 'border-white/10 bg-black/30 text-white' : 'border-black/10 bg-neutral-50 text-neutral-900'
                        }`}
                      >
                        <optgroup label="Local CLI (no API key)">
                          <option value="command-code-cli">Command Code CLI</option>
                          <option value="opencode-cli">OpenCode CLI</option>
                          <option value="claude-cli">Claude Code CLI</option>
                          <option value="gemini-cli">Gemini CLI</option>
                          <option value="codex-cli">Codex CLI</option>
                        </optgroup>
                        <optgroup label="API Key">
                          <option value="gemini">Gemini API</option>
                          <option value="anthropic">Anthropic API</option>
                          <option value="openai">OpenAI API</option>
                          <option value="openrouter">OpenRouter</option>
                        </optgroup>
                      </select>
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[10px] font-medium text-neutral-400 uppercase">Model</span>
                      <input
                        type="text"
                        value={aiModel}
                        onChange={(e) => setAiModel(e.target.value)}
                        className={`w-full rounded-lg border px-2 py-1.5 font-mono text-[11px] outline-none ${
                          darkMode ? 'border-white/10 bg-black/30 text-white' : 'border-black/10 bg-neutral-50 text-neutral-900'
                        }`}
                      />
                    </label>
                  </div>
                  {!isCli && (
                    <label className="block">
                      <span className="mb-1 block text-[10px] font-medium text-neutral-400 uppercase">
                        API Key {aiConfigured ? '(already saved — paste to replace)' : ''}
                      </span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        data-1p-ignore="true"
                        placeholder="sk-… / AIza…"
                        value={aiKey}
                        onChange={(e) => setAiKey(e.target.value)}
                        className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${
                          darkMode ? 'border-white/10 bg-black/30 text-white' : 'border-black/10 bg-neutral-50 text-neutral-900'
                        }`}
                      />
                    </label>
                  )}
                  <button
                    type="submit"
                    disabled={!isCli && !aiKey.trim()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#d94e28] py-2 text-xs font-medium text-white transition hover:bg-[#c24220] disabled:opacity-45"
                  >
                    {aiSaved ? <Check className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
                    {aiSaved ? 'Saved!' : isCli ? 'Use local CLI' : 'Save API key'}
                  </button>

                  {Object.keys(perfSummary).length > 0 && (
                    <div className={`rounded-xl border p-2.5 ${darkMode ? 'border-white/8 bg-black/25' : 'border-black/8 bg-neutral-50'}`}>
                      <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold text-neutral-400 uppercase">
                        <span>Avg speed</span>
                        <span className="font-mono font-normal">.mache-perf.jsonl</span>
                      </div>
                      <div className="space-y-1">
                        {Object.entries(perfSummary).map(([k, s]) => (
                          <div key={k} className="flex items-center justify-between gap-2 text-[10px]">
                            <span className="truncate font-mono text-neutral-400">{k.replace('-cli', '')}</span>
                            <span className="tabular-nums shrink-0 font-mono font-medium">
                              {(s.avgTotalMs / 1000).toFixed(1)}s
                              {s.avgFirstByteMs !== null ? ` (ttfb ${(s.avgFirstByteMs / 1000).toFixed(1)}s)` : ''} · {s.runs}×
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </form>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </header>
  );
}
