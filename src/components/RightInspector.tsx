import type { FrameInteractionMode, ShaderConfig } from '@shared/types';
import {
  Camera,
  Code2,
  Copy,
  Crosshair,
  MousePointer2,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { runFrameCommand } from '../lib/bridgeClient';
import { actions } from '../lib/elementActions';
import { exportFrameHtml, exportFramePng, saveToLibrary } from '../lib/exportActions';
import { useCanvasStore } from '../store/canvasStore';
import { SHADER_PRESETS } from './ShaderBackdrop';

const PRESETS = [
  { label: 'Desktop', width: 1280, height: 720 },
  { label: 'Tablet', width: 768, height: 1024 },
  { label: 'Mobile', width: 390, height: 844 },
  { label: 'Card', width: 420, height: 420 },
];

interface RightInspectorProps {
  onApplyElementStyle: (
    frameId: string,
    selector: string,
    styles: Record<string, string>,
    text?: string,
  ) => void;
}

export function RightInspector({ onApplyElementStyle }: RightInspectorProps) {
  const {
    rightOpen,
    darkMode,
    frames,
    selectedId,
    frameMode,
    selectedElement,
    setFrameMode,
    pushHistory,
    updateFrameLocal,
    commitFrame,
    duplicateFrame,
    deleteFrame,
    addComment,
    triggerReveal,
  } = useCanvasStore();

  const frame = frames.find((f) => f.id === selectedId) ?? null;
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<'design' | 'shader' | 'code'>('design');
  const [draftFrameName, setDraftFrameName] = useState(frame?.name ?? '');
  const [draftHtml, setDraftHtml] = useState(frame?.html ?? '');
  const [elNote, setElNote] = useState('');
  const htmlTimer = useRef<number | null>(null);
  const codeBurstRef = useRef<string | null>(null);
  const codeBurstTimer = useRef<number | null>(null);

  useEffect(() => {
    setDraftFrameName(frame?.name ?? '');
  }, [frame?.id, frame?.name]);

  useEffect(() => {
    setDraftHtml(frame?.html ?? '');
  }, [frame?.id, frame?.html]);

  useEffect(() => {
    if (selectedElement) setTab('design');
  }, [selectedElement?.selector]);

  const handleNumber = (field: 'x' | 'y' | 'width' | 'height', raw: string) => {
    if (!frame) return;
    const value = Number(raw);
    if (Number.isNaN(value)) return;
    pushHistory();
    commitFrame(frame.id, { [field]: value }).catch(() => undefined);
  };

  const handleHtmlChange = (value: string) => {
    if (!frame) return;
    if (codeBurstRef.current !== frame.id) {
      pushHistory();
      codeBurstRef.current = frame.id;
    }
    if (codeBurstTimer.current) window.clearTimeout(codeBurstTimer.current);
    codeBurstTimer.current = window.setTimeout(() => {
      codeBurstRef.current = null;
    }, 900);

    setDraftHtml(value);
    updateFrameLocal(frame.id, { html: value });
    if (htmlTimer.current) window.clearTimeout(htmlTimer.current);
    const frameId = frame.id;
    htmlTimer.current = window.setTimeout(() => {
      commitFrame(frameId, { html: value }).catch(() => undefined);
    }, 320);
  };

  const updateShader = (next: ShaderConfig | null) => {
    if (!frame) return;
    commitFrame(frame.id, { shader: next }).catch(() => undefined);
  };

  const inputCls = darkMode
    ? 'border-white/8 bg-black/30 text-neutral-100 focus-within:border-white/25'
    : 'border-black/8 bg-neutral-50 text-neutral-800 focus-within:border-black/25 focus-within:bg-white';

  return (
    <AnimatePresence>
      {rightOpen && (
        <motion.aside
          initial={{ opacity: 0, x: 18 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 18 }}
          transition={{ type: 'spring', stiffness: 460, damping: 36 }}
          className={`fixed top-[74px] right-3.5 bottom-3.5 z-20 flex w-[340px] flex-col overflow-hidden rounded-2xl border backdrop-blur-xl ${
            darkMode
              ? 'border-white/10 bg-[#181817]/88 text-neutral-100 shadow-[0_8px_30px_rgba(0,0,0,0.4)]'
              : 'border-black/8 bg-white/88 text-neutral-900 shadow-[0_8px_30px_rgba(0,0,0,0.06)]'
          }`}
        >
          {!frame ? (
            <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                  <p className={`text-[13px] font-medium ${darkMode ? 'text-neutral-300' : 'text-neutral-600'}`}>
                    No frame selected
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-neutral-400">
                Click a frame to inspect geometry, shaders, and HTML. Double-click a frame to
                select and edit elements directly.
              </p>
            </div>
          ) : (
            <>
              {/* Header */}
              <div className={`flex items-center gap-1.5 border-b px-3 py-2.5 ${darkMode ? 'border-white/8' : 'border-black/8'}`}>
                <input
                  type="text"
                  autoComplete="off"
                  data-1p-ignore="true"
                  value={draftFrameName}
                  onChange={(e) => setDraftFrameName(e.target.value)}
                  onBlur={() => {
                    const cleaned = draftFrameName.trim() || frame.name;
                    setDraftFrameName(cleaned);
                    if (cleaned !== frame.name) commitFrame(frame.id, { name: cleaned });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      setDraftFrameName(frame.name);
                      e.currentTarget.blur();
                    }
                  }}
                  className={`min-w-0 flex-1 rounded-lg bg-transparent px-2 py-1 text-[13px] font-semibold outline-none ${
                    darkMode ? 'hover:bg-white/8 focus:bg-black/40' : 'hover:bg-black/5 focus:bg-white focus:ring-1 focus:ring-black/15'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => triggerReveal(frame.id)}
                  title="Replay build animation"
                  className={`flex h-6 w-6 items-center justify-center rounded-md transition ${
                    darkMode ? 'text-neutral-400 hover:bg-white/10 hover:text-white' : 'text-neutral-500 hover:bg-black/6 hover:text-neutral-900'
                  }`}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <a
                  href={`/api/frames/${encodeURIComponent(frame.id)}/screenshot?scale=2&download=1`}
                  title="Export PNG @2x"
                  className={`flex h-6 w-6 items-center justify-center rounded-md transition ${
                    darkMode ? 'text-neutral-400 hover:bg-white/10 hover:text-white' : 'text-neutral-500 hover:bg-black/6 hover:text-neutral-900'
                  }`}
                >
                  <Camera className="h-3.5 w-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => duplicateFrame(frame.id)}
                  title="Duplicate frame (⌘D)"
                  className={`flex h-6 w-6 items-center justify-center rounded-md transition ${
                    darkMode ? 'text-neutral-400 hover:bg-white/10 hover:text-white' : 'text-neutral-500 hover:bg-black/6 hover:text-neutral-900'
                  }`}
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => deleteFrame(frame.id)}
                  title="Delete frame"
                  className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition hover:bg-red-500/15 hover:text-red-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Export / ship */}
              <div className={`flex items-center gap-1 border-b px-3 py-2 ${darkMode ? 'border-white/8' : 'border-black/8'}`}>
                <span className={`mr-auto text-[10px] font-medium tracking-wide uppercase ${darkMode ? 'text-neutral-500' : 'text-neutral-400'}`}>
                  Export
                </span>
                {(
                  [
                    { label: 'PNG @2x', run: () => exportFramePng(frame.id) },
                    { label: 'HTML', run: () => exportFrameHtml(frame.id) },
                    {
                      label: copied ? 'Copied' : 'Copy code',
                      run: async () => {
                        await actions.copyCode(frame.id);
                        setCopied(true);
                        window.setTimeout(() => setCopied(false), 1200);
                      },
                    },
                    {
                      label: 'React',
                      title: 'Copy as a React component',
                      run: async () => {
                        const res = await fetch(`/api/frames/${encodeURIComponent(frame.id)}/export.tsx`);
                        await navigator.clipboard?.writeText(await res.text());
                      },
                    },
                    { label: 'Save', run: () => saveToLibrary('frame', frame.id), title: 'Save as screen in the library' },
                  ] as { label: string; run: () => unknown; title?: string }[]
                ).map((b) => (
                  <button
                    key={b.label}
                    type="button"
                    title={b.title}
                    onClick={() => void b.run()}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                      darkMode ? 'text-neutral-300 hover:bg-white/10' : 'text-neutral-600 hover:bg-black/6 hover:text-neutral-900'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>

              {/* 3-way interaction mode */}
              <div className={`border-b px-3 py-2 ${darkMode ? 'border-white/8' : 'border-black/8'}`}>
                <div className={`grid grid-cols-3 gap-1 rounded-xl p-0.5 ${darkMode ? 'bg-white/6' : 'bg-black/5'}`}>
                  {(
                    [
                      { id: 'frame', label: 'Frame', icon: MousePointer2 },
                      { id: 'inspect', label: 'Inspect', icon: Crosshair },
                      { id: 'play', label: 'Play', icon: Play },
                    ] as { id: FrameInteractionMode; label: string; icon: typeof Play }[]
                  ).map(({ id, label, icon: Icon }) => {
                    const active = frameMode === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setFrameMode(id)}
                        className={`relative flex items-center justify-center gap-1 rounded-lg py-1 text-[11px] font-medium transition-colors ${
                          active
                            ? id === 'inspect'
                              ? 'text-white'
                              : darkMode
                                ? 'text-neutral-900'
                                : 'text-neutral-900'
                            : 'text-neutral-400 hover:text-neutral-600'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="frame-mode-pill"
                            transition={{ type: 'spring', stiffness: 520, damping: 36 }}
                            className={`absolute inset-0 rounded-lg shadow-2xs ${
                              id === 'inspect' ? 'bg-[#d94e28]' : darkMode ? 'bg-neutral-100' : 'bg-white'
                            }`}
                          />
                        )}
                        <Icon className="relative h-3 w-3" />
                        <span className="relative">{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Inspector tabs */}
              <div className={`grid grid-cols-3 gap-1 border-b p-1.5 ${darkMode ? 'border-white/8' : 'border-black/8'}`}>
                {(
                  [
                    { id: 'design', label: 'Design', icon: Sliders },
                    { id: 'shader', label: 'Shader', icon: Sparkles },
                    { id: 'code', label: 'Code', icon: Code2 },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = tab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTab(id)}
                      className={`relative flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-medium transition-colors ${
                        active
                          ? darkMode
                            ? 'text-neutral-900'
                            : 'text-white'
                          : darkMode
                            ? 'text-neutral-400 hover:text-neutral-100'
                            : 'text-neutral-500 hover:text-neutral-900'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="right-tab-pill"
                          transition={{ type: 'spring', stiffness: 520, damping: 36 }}
                          className={`absolute inset-0 rounded-xl ${darkMode ? 'bg-neutral-100' : 'bg-neutral-900'}`}
                        />
                      )}
                      <Icon className="relative h-3 w-3" />
                      <span className="relative">{label}</span>
                    </button>
                  );
                })}
              </div>

              {tab === 'design' && (
                <div className="flex-1 space-y-4 overflow-y-auto p-3">
                  {/* Direct element editor */}
                  {selectedElement && selectedElement.frameId === frame.id ? (
                    <div className={`space-y-3 rounded-xl border p-3 ${darkMode ? 'border-[#d94e28]/35 bg-[#d94e28]/6' : 'border-[#d94e28]/25 bg-[#d94e28]/4'}`}>
                      <div className="flex items-center justify-between">
                        <span className="rounded bg-[#d94e28] px-1.5 py-0.5 font-mono text-[10px] font-medium text-white">
                          &lt;{selectedElement.tag}&gt;
                        </span>
                        <span className="text-[10px] text-neutral-400">Double-click text to edit inline</span>
                      </div>

                      {selectedElement.isLeafText && (
                        <label className="block">
                          <span className="mb-1 block text-[10px] font-medium text-neutral-400 uppercase">Text</span>
                          <input
                            type="text"
                            value={selectedElement.text ?? ''}
                            onChange={(e) =>
                              onApplyElementStyle(frame.id, selectedElement.selector, {}, e.target.value)
                            }
                            className={`w-full rounded-lg border px-2 py-1.5 text-xs outline-none ${inputCls}`}
                          />
                        </label>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <label className="block">
                          <span className="mb-1 block text-[10px] font-medium text-neutral-400 uppercase">Color</span>
                          <div className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 ${inputCls}`}>
                            <input
                              type="color"
                              value={selectedElement.styles.color.startsWith('#') ? selectedElement.styles.color : '#161614'}
                              onChange={(e) =>
                                onApplyElementStyle(frame.id, selectedElement.selector, { color: e.target.value })
                              }
                              className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
                            />
                            <input
                              type="text"
                              value={selectedElement.styles.color}
                              onChange={(e) =>
                                onApplyElementStyle(frame.id, selectedElement.selector, { color: e.target.value })
                              }
                              className="w-full bg-transparent font-mono text-[11px] outline-none"
                            />
                          </div>
                        </label>

                        <label className="block">
                          <span className="mb-1 block text-[10px] font-medium text-neutral-400 uppercase">Fill</span>
                          <div className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 ${inputCls}`}>
                            <input
                              type="color"
                              value={selectedElement.styles.backgroundColor.startsWith('#') ? selectedElement.styles.backgroundColor : '#ffffff'}
                              onChange={(e) =>
                                onApplyElementStyle(frame.id, selectedElement.selector, { backgroundColor: e.target.value })
                              }
                              className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
                            />
                            <input
                              type="text"
                              value={selectedElement.styles.backgroundColor}
                              onChange={(e) =>
                                onApplyElementStyle(frame.id, selectedElement.selector, { backgroundColor: e.target.value })
                              }
                              className="w-full bg-transparent font-mono text-[11px] outline-none"
                            />
                          </div>
                        </label>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            ['fontSize', 'Size'],
                            ['fontWeight', 'Weight'],
                            ['borderRadius', 'Radius'],
                            ['padding', 'Padding'],
                          ] as const
                        ).map(([prop, label]) => (
                          <label key={prop} className="block">
                            <span className="mb-1 block text-[10px] font-medium text-neutral-400 uppercase">{label}</span>
                            <input
                              type="text"
                              value={selectedElement.styles[prop]}
                              onChange={(e) =>
                                onApplyElementStyle(frame.id, selectedElement.selector, { [prop]: e.target.value })
                              }
                              className={`w-full rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${inputCls}`}
                            />
                          </label>
                        ))}
                      </div>

                      {/* Flow link: clicking this element in Play / Present goes to another frame */}
                      <label className="flex items-center gap-2 pt-1">
                        <span className="shrink-0 text-[10px] font-medium tracking-wide text-neutral-400 uppercase">Link to</span>
                        <select
                          value={selectedElement.link ?? ''}
                          onChange={(e) => {
                            if (!selectedElement.mid) return;
                            void runFrameCommand(frame.id, {
                              op: 'set-attr',
                              mid: selectedElement.mid,
                              name: 'data-link',
                              value: e.target.value || null,
                            });
                          }}
                          className={`min-w-0 flex-1 rounded-lg border px-2 py-1 text-[11px] outline-none ${inputCls}`}
                        >
                          <option value="">None</option>
                          {frames
                            .filter((f) => f.pageId === frame.pageId && f.id !== frame.id)
                            .map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name}
                              </option>
                            ))}
                        </select>
                      </label>

                      {/* Quick element-anchored feedback note */}
                      <div className="flex gap-1.5 pt-1">
                        <input
                          type="text"
                          name="mache-element-note"
                          autoComplete="off"
                          data-1p-ignore="true"
                          data-lpignore="true"
                          data-bwignore="true"
                          data-form-type="other"
                          value={elNote}
                          onChange={(e) => setElNote(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter' && elNote.trim()) {
                              e.preventDefault();
                              await addComment({
                                frameId: frame.id,
                                x: frame.x + frame.width + 14,
                                y: frame.y,
                                relX: frame.width + 14,
                                relY: 0,
                                selector: selectedElement.selector,
                                elementTag: selectedElement.tag,
                                elementHtml: selectedElement.html,
                                text: elNote.trim(),
                                status: 'queued',
                              });
                              setElNote('');
                            }
                          }}
                          placeholder={`Ask AI to tweak <${selectedElement.tag}>…`}
                          className={`min-w-0 flex-1 rounded-lg border px-2 py-1 text-[11px] outline-none ${inputCls}`}
                        />
                        <button
                          type="button"
                          disabled={!elNote.trim()}
                          onClick={async () => {
                            if (!elNote.trim()) return;
                            await addComment({
                              frameId: frame.id,
                              x: frame.x + 28,
                              y: frame.y + 28,
                              relX: 28,
                              relY: 28,
                              selector: selectedElement.selector,
                              elementTag: selectedElement.tag,
                              elementHtml: selectedElement.html,
                              text: elNote.trim(),
                              status: 'queued',
                            });
                            setElNote('');
                          }}
                          className="rounded-lg bg-[#d94e28] px-2.5 py-1 text-[10px] font-medium text-white transition hover:bg-[#c24220] disabled:opacity-45"
                        >
                          Note
                        </button>
                      </div>
                    </div>
                  ) : frameMode === 'inspect' ? (
                    <div className={`rounded-xl border border-dashed p-3 text-center text-[11px] ${darkMode ? 'border-[#d94e28]/40 text-neutral-400' : 'border-[#d94e28]/35 text-neutral-500'}`}>
                      Hover and click any element inside <strong>{frame.name}</strong> to edit it live.
                    </div>
                  ) : null}

                  {/* Frame geometry */}
                  <div>
                    <span className="mb-2 block text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
                      Layout
                    </span>
                    <div className="mb-2 grid grid-cols-2 gap-2">
                      {(['x', 'y', 'width', 'height'] as const).map((field) => (
                        <label key={field} className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${inputCls}`}>
                          <span className="w-3 text-[11px] font-medium text-neutral-400 uppercase">{field[0]}</span>
                          <input
                            type="number"
                            value={frame[field]}
                            onChange={(e) => handleNumber(field, e.target.value)}
                            className="tabular-nums w-full bg-transparent text-[13px] outline-none"
                          />
                        </label>
                      ))}
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            pushHistory();
                            commitFrame(frame.id, { width: preset.width, height: preset.height });
                          }}
                          className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                            darkMode
                              ? 'border-white/10 bg-white/4 text-neutral-300 hover:border-white/25'
                              : 'border-black/8 bg-white text-neutral-600 hover:border-black/20 hover:text-neutral-900'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Semantic caption (Elyx-style) */}
                  <div>
                    <span className="mb-2 block text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
                      Caption
                    </span>
                    <input
                      type="text"
                      autoComplete="off"
                      data-1p-ignore="true"
                      placeholder="Short note shown under this frame…"
                      defaultValue={frame.caption ?? ''}
                      key={`cap-${frame.id}-${frame.caption ?? ''}`}
                      onBlur={(e) => {
                        const val = e.target.value.trim();
                        if (val !== (frame.caption ?? '')) commitFrame(frame.id, { caption: val });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      className={`w-full rounded-lg border px-2.5 py-2 text-xs outline-none ${inputCls}`}
                    />
                  </div>

                  {/* Background */}
                  <div>
                    <span className="mb-2 block text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
                      Surface
                    </span>
                    <div className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 ${inputCls}`}>
                      <input
                        type="color"
                        value={frame.background?.startsWith('#') ? frame.background : '#ffffff'}
                        onChange={(e) => commitFrame(frame.id, { background: e.target.value })}
                        className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
                      />
                      <input
                        type="text"
                        value={frame.background ?? '#ffffff'}
                        onChange={(e) => commitFrame(frame.id, { background: e.target.value })}
                        className="w-full bg-transparent font-mono text-xs outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}

              {tab === 'shader' && (
                <div className="flex-1 space-y-4 overflow-y-auto p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
                      Paper Shaders (Apache-2.0)
                    </span>
                    {frame.shader && (
                      <button
                        type="button"
                        onClick={() => updateShader(null)}
                        className="text-[11px] font-medium text-red-500 hover:underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {SHADER_PRESETS.map((preset) => {
                      const active = frame.shader?.kind === preset.kind;
                      const grad = `linear-gradient(135deg, ${preset.config.colorBack ?? preset.config.colors[0]}, ${preset.config.colors[preset.config.colors.length - 1]})`;
                      return (
                        <button
                          key={preset.kind}
                          type="button"
                          onClick={() => updateShader(preset.config)}
                          className={`group overflow-hidden rounded-xl border p-1.5 text-left transition ${
                            active
                              ? 'border-[#d94e28] ring-2 ring-[#d94e28]/20'
                              : darkMode
                                ? 'border-white/10 hover:border-white/25'
                                : 'border-black/8 hover:border-black/25'
                          }`}
                        >
                          <div
                            style={{ background: grad }}
                            className="mb-1.5 h-12 w-full rounded-lg transition-transform duration-200 group-hover:scale-[1.03]"
                          />
                          <div className="px-0.5 text-[11px] font-medium">{preset.label}</div>
                        </button>
                      );
                    })}
                  </div>

                  {frame.shader && (
                    <div className="space-y-3 pt-1">
                      <label className="block">
                        <div className="mb-1 flex justify-between text-[11px]">
                          <span className="text-neutral-400">Speed</span>
                          <span className="tabular-nums font-mono">{frame.shader.speed.toFixed(2)}</span>
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="2"
                          step="0.05"
                          value={frame.shader.speed}
                          onChange={(e) => updateShader({ ...frame.shader!, speed: Number(e.target.value) })}
                          className="w-full accent-[#d94e28]"
                        />
                      </label>
                      <label className="block">
                        <div className="mb-1 flex justify-between text-[11px]">
                          <span className="text-neutral-400">Scale</span>
                          <span className="tabular-nums font-mono">{frame.shader.scale.toFixed(2)}</span>
                        </div>
                        <input
                          type="range"
                          min="0.2"
                          max="2.5"
                          step="0.05"
                          value={frame.shader.scale}
                          onChange={(e) => updateShader({ ...frame.shader!, scale: Number(e.target.value) })}
                          className="w-full accent-[#d94e28]"
                        />
                      </label>
                      <label className="block">
                        <div className="mb-1 flex justify-between text-[11px]">
                          <span className="text-neutral-400">Opacity</span>
                          <span className="tabular-nums font-mono">{Math.round(frame.shader.opacity * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min="0.05"
                          max="1"
                          step="0.05"
                          value={frame.shader.opacity}
                          onChange={(e) => updateShader({ ...frame.shader!, opacity: Number(e.target.value) })}
                          className="w-full accent-[#d94e28]"
                        />
                      </label>
                      <p className="text-[10px] leading-relaxed text-neutral-400">
                        Tip: use <code className="font-mono">background: transparent</code> on your frame wrapper so the live shader shines through.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {tab === 'code' && (
                <div className="flex flex-1 flex-col overflow-hidden p-3">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="font-mono text-[10px] text-neutral-400">frames/{frame.id}.html</span>
                    <span className="text-[10px] text-neutral-400">Auto-saves</span>
                  </div>
                  <textarea
                    value={draftHtml}
                    onChange={(e) => handleHtmlChange(e.target.value)}
                    spellCheck={false}
                    className={`code-editor flex-1 rounded-xl border p-2.5 text-[11px] leading-relaxed outline-none ${inputCls}`}
                  />
                </div>
              )}
            </>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
