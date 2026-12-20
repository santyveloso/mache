import { APP_NAME } from '@shared/constants';
import { Check, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export type LogoId = 'peel' | 'crease' | 'weave' | 'mold' | 'deckle';

export const LOGO_OPTIONS: { id: LogoId; name: string; concept: string; note: string }[] = [
  {
    id: 'peel',
    name: 'Peel',
    concept: 'Sheet & layer',
    note: 'A crisp artboard with a peeled corner revealing the code layer beneath.',
  },
  {
    id: 'crease',
    name: 'Crease',
    concept: 'Flat → sculpted',
    note: 'A single square of paper folded diagonally into a molded 3D form.',
  },
  {
    id: 'weave',
    name: 'Weave',
    concept: 'Papier-mâché strips',
    note: 'Two interlocking strips bonded cross-grain, forming a solid surface.',
  },
  {
    id: 'mold',
    name: 'Mold',
    concept: 'Pressed over form',
    note: 'A sheet draped smoothly over an organic contour inside a clean frame.',
  },
  {
    id: 'deckle',
    name: 'Deckle',
    concept: 'Handmade sheets',
    note: 'Two offset handmade artboards with a crisp notch — minimal & tactile.',
  },
];

export function MacheLogo({
  id,
  size = 20,
  className = '',
}: {
  id: LogoId;
  size?: number;
  className?: string;
}) {
  switch (id) {
    case 'peel':
      // Crisp artboard with bottom-right corner smoothly peeled back
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <path
            d="M5.5 3.5H18.5C19.6 3.5 20.5 4.4 20.5 5.5V13.5L13.5 20.5H5.5C4.4 20.5 3.5 19.6 3.5 18.5V5.5C3.5 4.4 4.4 3.5 5.5 3.5Z"
            fill="currentColor"
          />
          <path
            d="M20.5 13.5H15.5C14.4 13.5 13.5 14.4 13.5 15.5V20.5L20.5 13.5Z"
            fill="currentColor"
            fillOpacity="0.32"
          />
        </svg>
      );

    case 'crease':
      // Single sheet creased diagonally into two sculptural light/shadow planes
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <path d="M4 6.5L12 3.5L20 6.5L12 12L4 6.5Z" fill="currentColor" fillOpacity="0.28" />
          <path d="M4 6.5L12 12V20.5L4 17V6.5Z" fill="currentColor" />
          <path d="M20 6.5L12 12V20.5L20 17V6.5Z" fill="currentColor" fillOpacity="0.62" />
        </svg>
      );

    case 'weave':
      // Two cross-laminated papier-mâché strips bonded together (woven square)
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <rect
            x="3.5"
            y="8.5"
            width="17"
            height="7"
            rx="3.5"
            transform="rotate(-35 12 12)"
            fill="currentColor"
            fillOpacity="0.34"
          />
          <rect
            x="3.5"
            y="8.5"
            width="17"
            height="7"
            rx="3.5"
            transform="rotate(35 12 12)"
            fill="currentColor"
          />
        </svg>
      );

    case 'mold':
      // Frame holding a smooth molded curve (sheet pressed over a form)
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="currentColor" fillOpacity="0.16" />
          <path
            d="M3.5 14.5C7 14.5 7.8 8.5 12 8.5C16.2 8.5 17 14.5 20.5 14.5V16.5C20.5 18.7 18.7 20.5 16.5 20.5H7.5C5.3 20.5 3.5 18.7 3.5 16.5V14.5Z"
            fill="currentColor"
          />
          <circle cx="12" cy="14.5" r="1.5" fill="currentColor" fillOpacity="0.22" />
        </svg>
      );

    case 'deckle':
      // Two crisp stacked artboards/sheets slightly offset
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <rect x="7.5" y="3.5" width="13" height="14" rx="2.5" fill="currentColor" fillOpacity="0.28" />
          <rect x="3.5" y="6.5" width="13" height="14" rx="2.5" fill="currentColor" />
        </svg>
      );
  }
}

interface LogoPickerModalProps {
  open: boolean;
  selected: LogoId;
  dark: boolean;
  onSelect: (id: LogoId) => void;
  onClose: () => void;
}

export function LogoPickerModal({
  open,
  selected,
  dark,
  onSelect,
  onClose,
}: LogoPickerModalProps) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-2xl rounded-2xl border p-6 shadow-2xl ${
              dark
                ? 'border-white/10 bg-[#171716] text-neutral-100'
                : 'border-black/10 bg-white text-neutral-900'
            }`}
          >
            <div className="mb-5 flex items-start justify-between">
              <div>
                <h2 className="text-sm font-semibold tracking-tight">{APP_NAME} — 5 logo concepts</h2>
                <p className={`mt-0.5 text-xs ${dark ? 'text-neutral-400' : 'text-neutral-500'}`}>
                  Pure monochrome marks rooted in paper, layering &amp; sculpting. Click to preview live.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                  dark ? 'text-neutral-400 hover:bg-white/10' : 'text-neutral-500 hover:bg-black/5'
                }`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {LOGO_OPTIONS.map((opt, idx) => {
                const active = opt.id === selected;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onSelect(opt.id)}
                    className={`group relative flex flex-col rounded-xl border p-3.5 text-left transition ${
                      active
                        ? 'border-neutral-900 ring-2 ring-neutral-900/15 dark:border-white dark:ring-white/15'
                        : dark
                          ? 'border-white/10 hover:border-white/25'
                          : 'border-black/8 hover:border-black/25'
                    }`}
                  >
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="font-mono text-[10px] text-neutral-400">
                        0{idx + 1} · {opt.concept}
                      </span>
                      {active && (
                        <span
                          className={`flex h-4 w-4 items-center justify-center rounded-full ${
                            dark ? 'bg-white text-neutral-900' : 'bg-neutral-900 text-white'
                          }`}
                        >
                          <Check className="h-2.5 w-2.5" />
                        </span>
                      )}
                    </div>

                    {/* Light + Dark preview */}
                    <div className="mb-3 grid grid-cols-2 overflow-hidden rounded-lg border border-black/8">
                      <div className="flex h-18 items-center justify-center bg-[#f4f3ef] text-[#161614]">
                        <MacheLogo
                          id={opt.id}
                          size={30}
                          className="transition-transform duration-200 group-hover:scale-110"
                        />
                      </div>
                      <div className="flex h-18 items-center justify-center bg-[#141413] text-[#f5f4f0]">
                        <MacheLogo
                          id={opt.id}
                          size={30}
                          className="transition-transform duration-200 group-hover:scale-110"
                        />
                      </div>
                    </div>

                    {/* Lockup */}
                    <div className="mb-1 flex items-center gap-1.5">
                      <MacheLogo id={opt.id} size={14} />
                      <span className="text-xs font-semibold tracking-tight">{APP_NAME}</span>
                      <span className="ml-auto font-mono text-[10px] text-neutral-400">{opt.name}</span>
                    </div>
                    <p className={`text-[11px] leading-snug ${dark ? 'text-neutral-400' : 'text-neutral-500'}`}>
                      {opt.note}
                    </p>
                  </button>
                );
              })}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
