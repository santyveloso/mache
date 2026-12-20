import { ArrowUp, Loader2, Shuffle, Sparkles, X } from 'lucide-react';
import { tryQuickEdit } from '../lib/quickEditApply';
import { runFrameCommand } from '../lib/bridgeClient';
import { motion } from 'motion/react';
import { useState } from 'react';
import { api } from '../lib/api';
import { useCanvasStore } from '../store/canvasStore';

const SIZE_PRESETS = [
  { label: 'Desktop', width: 1080, height: 680 },
  { label: 'Wide', width: 1280, height: 720 },
  { label: 'Mobile', width: 390, height: 844 },
  { label: 'Card', width: 460, height: 380 },
];

interface PromptBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  onCreatedFrame: (id: string) => void;
}

export function PromptBar({ inputRef, onCreatedFrame }: PromptBarProps) {
  const {
    darkMode,
    activePageId,
    frames,
    selectedId,
    selectedElement,
    agentActiveFrameId,
    selectFrame,
  } = useCanvasStore();

  const [text, setText] = useState('');
  const [sizeIdx, setSizeIdx] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  const selectedFrame = frames.find((f) => f.id === selectedId) ?? null;
  const targetElement =
    selectedElement && selectedFrame && selectedElement.frameId === selectedFrame.id
      ? selectedElement
      : null;
  const preset = SIZE_PRESETS[sizeIdx];
  const busy = submitting || Boolean(agentActiveFrameId);

  // "3 variants": parallel takes on the whole frame, drawn live under it. The prompt is optional.
  const handleVariants = async () => {
    if (!selectedFrame || busy) return;
    const prompt = text.trim();
    setSubmitting(true);
    setText('');
    try {
      await fetch(`/api/frames/${encodeURIComponent(selectedFrame.id)}/variants`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, count: 3 }),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    const prompt = text.trim();
    if (!prompt || busy) return;
    setSubmitting(true);
    try {
      if (selectedFrame) {
        setText('');
        // Simple orders ("vermelho", "maior e bold", "texto: …") are done locally, with no AI round-trip.
        if (await tryQuickEdit(prompt, selectedFrame.id, targetElement)) return;
        // With a selection, the server needs the element snippet to match verbatim in the base HTML.
        // Skip the iframe `serialize` round-trip when our in-memory frame HTML already matches:
        // - If a local edit hasn't flushed its debounced save yet, send `selectedFrame.html` directly (already serialized).
        // - Otherwise, if `selectedFrame.html` already includes `elementHtml`, the server's stored HTML already matches.
        let baseHtml: string | undefined;
        if (targetElement) {
          const dirty = Boolean(useCanvasStore.getState().dirtyHtmlFrames[selectedFrame.id]);
          if (dirty) {
            baseHtml = selectedFrame.html;
          } else if (!targetElement.html || !selectedFrame.html.includes(targetElement.html)) {
            baseHtml = await runFrameCommand<string>(selectedFrame.id, { op: 'serialize' }).catch(() => undefined);
          }
        }
        await api.promptFrame(selectedFrame.id, {
          prompt,
          ...(targetElement
            ? { selector: targetElement.selector, elementTag: targetElement.tag, elementHtml: targetElement.html, baseHtml }
            : {}),
        });
      } else {
        setText('');
        const created = await api.generateFrame({
          pageId: activePageId,
          prompt,
          width: preset.width,
          height: preset.height,
        });
        selectFrame(created.id);
        window.setTimeout(() => onCreatedFrame(created.id), 120);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex justify-center px-4">
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        className={`pointer-events-auto flex w-full max-w-xl items-center gap-2 rounded-2xl border px-3 py-2 backdrop-blur-xl transition-shadow ${
          darkMode
            ? 'border-white/12 bg-[#181817]/94 text-neutral-100 shadow-[0_14px_40px_rgba(0,0,0,0.55)] focus-within:border-white/25'
            : 'border-black/10 bg-white/95 text-neutral-900 shadow-[0_14px_40px_rgba(0,0,0,0.12)] focus-within:border-black/25'
        }`}
      >
        <Sparkles className={`h-4 w-4 shrink-0 ${busy ? 'animate-pulse text-[#3b82f6]' : 'text-[#d94e28]'}`} />

        {selectedFrame ? (
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium ${
              darkMode ? 'bg-white/10 text-neutral-200' : 'bg-black/6 text-neutral-800'
            }`}
          >
            <span className="max-w-28 truncate">{selectedFrame.name}</span>
            {targetElement && (
              <span className="font-mono text-[10px] text-[#d94e28]">&lt;{targetElement.tag}&gt;</span>
            )}
            <button
              type="button"
              onClick={() => selectFrame(null)}
              title="Switch to creating a new frame"
              className="ml-0.5 rounded opacity-60 transition hover:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setSizeIdx((i) => (i + 1) % SIZE_PRESETS.length)}
            title={`New frame size (${preset.width}×${preset.height}) — click to cycle`}
            className={`shrink-0 rounded-lg border px-2 py-1 font-mono text-[10px] font-medium transition ${
              darkMode
                ? 'border-white/10 bg-white/5 text-neutral-300 hover:bg-white/10'
                : 'border-black/8 bg-neutral-100 text-neutral-600 hover:bg-black/8'
            }`}
          >
            + {preset.label}
          </button>
        )}

        <input
          ref={inputRef}
          type="text"
          name="mache-prompt-bar"
          autoComplete="off"
          data-1p-ignore="true"
          data-lpignore="true"
          data-bwignore="true"
          data-form-type="other"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && selectedFrame) {
              e.preventDefault();
              void handleVariants();
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            } else if (e.key === 'Escape') {
              e.currentTarget.blur();
            }
          }}
          placeholder={
            selectedFrame
              ? `Edit ${targetElement ? `<${targetElement.tag}>` : selectedFrame.name}, or ask for more screens…`
              : 'Describe a new frame to generate…'
          }
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-neutral-400"
        />

        {!text && !busy && (
          <kbd
            className={`hidden shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] sm:inline-block ${
              darkMode ? 'border-white/10 text-neutral-500' : 'border-black/10 text-neutral-400'
            }`}
          >
            ⌘J
          </kbd>
        )}

        {selectedFrame && !targetElement && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleVariants()}
            title="3 variants of this frame (⌘⏎). The prompt is optional."
            className={`flex h-8 shrink-0 items-center gap-1 rounded-xl border px-2 text-[11px] font-medium transition disabled:opacity-35 ${
              darkMode ? 'border-white/12 text-neutral-300 hover:bg-white/8' : 'border-black/10 text-neutral-600 hover:bg-black/5'
            }`}
          >
            <Shuffle className="h-3.5 w-3.5" />3
          </button>
        )}

        <button
          type="button"
          disabled={!text.trim() || busy}
          onClick={handleSubmit}
          title={selectedFrame ? 'Apply edit (Enter)' : 'Generate frame (Enter)'}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition disabled:opacity-35 ${
            selectedFrame
              ? 'bg-[#d94e28] text-white hover:bg-[#c24220]'
              : darkMode
                ? 'bg-neutral-100 text-neutral-900 hover:bg-white'
                : 'bg-neutral-900 text-white hover:bg-neutral-800'
          }`}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
        </button>
      </motion.div>
    </div>
  );
}
