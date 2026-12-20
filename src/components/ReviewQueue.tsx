import type { AiReview } from '@shared/types';
import { Check, RotateCcw } from 'lucide-react';
import { useCanvasStore } from '../store/canvasStore';

export async function acceptReview(id: string) {
  await fetch(`/api/reviews/${encodeURIComponent(id)}/accept`, { method: 'POST' });
}

export async function pickVariant(id: string, frameId: string) {
  await fetch(`/api/reviews/${encodeURIComponent(id)}/pick`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ frameId }),
  });
}

export async function revertReview(id: string) {
  await fetch(`/api/reviews/${encodeURIComponent(id)}/revert`, { method: 'POST' });
}

/** Latest pending review touching a frame (edited or created by it). */
export function reviewForFrame(reviews: AiReview[], frameId: string): AiReview | null {
  for (let i = reviews.length - 1; i >= 0; i -= 1) {
    const r = reviews[i];
    if (r.createdFrameIds.includes(frameId) || (r.frameId === frameId && r.beforeHtml !== undefined)) return r;
  }
  return null;
}

/** "To review · ✓ · ↺" next to a frame's name while an AI change on it is pending. */
export function FrameReviewBadge({ frameId }: { frameId: string }) {
  const review = useCanvasStore((s) => reviewForFrame(s.reviews, frameId));
  if (!review) return null;
  const created = review.createdFrameIds.includes(frameId);
  if (review.kind === 'variants' && created) {
    return (
      <span
        onPointerDown={(e) => e.stopPropagation()}
        className="flex items-center gap-0.5 rounded-md bg-[#3b82f6]/12 p-0.5 text-[10px] font-medium text-[#3b82f6]"
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void pickVariant(review.id, frameId);
          }}
          title="Use this variant: it replaces the original and the other variants are removed"
          className="flex items-center gap-1 rounded bg-[#3b82f6] px-1.5 py-0.5 text-white hover:bg-[#2563eb]"
        >
          <Check className="h-3 w-3" /> Pick
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void revertReview(review.id);
          }}
          title="Discard all variants"
          className="rounded px-1.5 py-0.5 hover:bg-[#3b82f6]/20"
        >
          Discard all
        </button>
      </span>
    );
  }
  return (
    <span
      onPointerDown={(e) => e.stopPropagation()}
      className="flex items-center gap-0.5 rounded-md bg-[#3b82f6]/12 py-0.5 pr-0.5 pl-1.5 text-[10px] font-medium text-[#3b82f6]"
      title={review.note}
    >
      {created ? 'New · review' : 'To review'}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void acceptReview(review.id);
        }}
        title="Accept"
        className="ml-0.5 flex h-4 w-4 items-center justify-center rounded hover:bg-[#3b82f6]/20"
      >
        <Check className="h-3 w-3" />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void revertReview(review.id);
        }}
        title={created ? 'Revert (removes the new frames)' : 'Revert to before this AI edit'}
        className="flex h-4 w-4 items-center justify-center rounded hover:bg-[#3b82f6]/20"
      >
        <RotateCcw className="h-3 w-3" />
      </button>
    </span>
  );
}

/** Top bar counter: how many AI changes wait, with Accept all. */
export function ReviewPill() {
  const count = useCanvasStore((s) => s.reviews.length);
  if (count === 0) return null;
  return (
    <div className="flex items-center gap-1 rounded-xl bg-[#3b82f6]/10 py-1 pr-1 pl-2.5 text-[12px] font-medium whitespace-nowrap text-[#3b82f6]">
      {count} to review
      <button
        type="button"
        onClick={() => void fetch('/api/reviews/accept-all', { method: 'POST' })}
        className="rounded-lg px-2 py-0.5 hover:bg-[#3b82f6]/15"
      >
        Accept all
      </button>
    </div>
  );
}
