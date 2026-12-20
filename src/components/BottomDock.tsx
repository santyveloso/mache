import type { ToolMode } from '@shared/types';
import {
  Frame as FrameIcon,
  Hand,
  Maximize2,
  MessageSquarePlus,
  MousePointer2,
  Plus,
  Redo2,
  Undo2,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useCanvasStore } from '../store/canvasStore';

interface BottomDockProps {
  onFit: () => void;
}

const TOOLS: { id: ToolMode; label: string; icon: typeof MousePointer2 }[] = [
  { id: 'select', label: 'Select (V)', icon: MousePointer2 },
  { id: 'hand', label: 'Hand / Pan (H or Space)', icon: Hand },
  { id: 'frame', label: 'Draw Frame (F)', icon: FrameIcon },
  { id: 'comment', label: 'Pin Comment (C)', icon: MessageSquarePlus },
];

export function BottomDock({ onFit }: BottomDockProps) {
  const { tool, past, future, darkMode, setTool, createFrame, undo, redo } = useCanvasStore();

  const iconBtn = `flex h-9 w-9 items-center justify-center rounded-xl transition-colors duration-150 ${
    darkMode
      ? 'text-neutral-300 hover:bg-white/10 hover:text-white disabled:opacity-25'
      : 'text-neutral-600 hover:bg-black/6 hover:text-neutral-900 disabled:opacity-25'
  }`;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[78px] z-30 flex justify-center">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        className={`pointer-events-auto flex items-center gap-1 rounded-2xl border p-1.5 backdrop-blur-xl ${
          darkMode
            ? 'border-white/10 bg-[#181817]/90 shadow-[0_10px_28px_rgba(0,0,0,0.45)]'
            : 'border-black/8 bg-white/92 shadow-[0_10px_28px_rgba(0,0,0,0.1)]'
        }`}
      >
        {TOOLS.map(({ id, label, icon: Icon }) => {
          const active = tool === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTool(id)}
              title={label}
              className={`relative flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
                active
                  ? darkMode
                    ? 'text-neutral-900'
                    : 'text-white'
                  : darkMode
                    ? 'text-neutral-300 hover:text-white'
                    : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="dock-active-pill"
                  transition={{ type: 'spring', stiffness: 520, damping: 36 }}
                  className={`absolute inset-0 rounded-xl shadow-xs ${
                    darkMode ? 'bg-neutral-100' : 'bg-neutral-900'
                  }`}
                />
              )}
              <Icon className="relative h-[18px] w-[18px]" />
            </button>
          );
        })}

        <div className={`mx-1 h-6 w-px ${darkMode ? 'bg-white/10' : 'bg-black/10'}`} />

        <button type="button" onClick={() => createFrame()} title="Quick add frame" className={iconBtn}>
          <Plus className="h-[18px] w-[18px]" />
        </button>
        <button type="button" onClick={onFit} title="Fit all frames (1)" className={iconBtn}>
          <Maximize2 className="h-4 w-4" />
        </button>

        <div className={`mx-1 h-6 w-px ${darkMode ? 'bg-white/10' : 'bg-black/10'}`} />

        <button type="button" onClick={() => undo()} disabled={past.length === 0} title="Undo (⌘Z / Ctrl+Z)" className={iconBtn}>
          <Undo2 className="h-[18px] w-[18px]" />
        </button>
        <button type="button" onClick={() => redo()} disabled={future.length === 0} title="Redo (⌘⇧Z / Ctrl+Y)" className={iconBtn}>
          <Redo2 className="h-[18px] w-[18px]" />
        </button>
      </motion.div>
    </div>
  );
}
