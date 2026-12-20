import type { Frame } from '@shared/types';

type Links = Record<string, { target: string; x: number; y: number; w: number; h: number }[]>;

const COLOR = '#3b82f6';

/** Prototype links drawn on the canvas (canvas coordinates, inside the zoomed layer). */
export function FlowArrows({ frames, links, zoom }: { frames: Frame[]; links: Links; zoom: number }) {
  const byId = new Map(frames.map((f) => [f.id, f]));
  const sw = 1.6 / Math.max(zoom, 0.1);
  const paths: { key: string; d: string; box: { x: number; y: number; w: number; h: number } }[] = [];

  for (const from of frames) {
    for (const [i, l] of (links[from.id] ?? []).entries()) {
      const to = byId.get(l.target);
      if (!to || to.id === from.id) continue;
      // Clamp to the visible frame (a link further down the page starts at the frame's bottom edge).
      const box = {
        x: from.x + Math.min(l.x, from.width - 4),
        y: from.y + Math.min(l.y, from.height - 4),
        w: Math.max(4, Math.min(l.w, from.width - l.x)),
        h: Math.max(4, Math.min(l.h, from.height - l.y)),
      };
      const rightward = to.x >= from.x + from.width / 2;
      const sx = rightward ? box.x + box.w : box.x;
      const sy = box.y + box.h / 2;
      const tx = rightward ? to.x : to.x + to.width;
      const ty = to.y + Math.min(to.height / 2, 140);
      const bend = Math.max(60, Math.abs(tx - sx) / 2);
      const c1 = rightward ? sx + bend : sx - bend;
      const c2 = rightward ? tx - bend : tx + bend;
      paths.push({ key: `${from.id}-${i}`, d: `M ${sx} ${sy} C ${c1} ${sy}, ${c2} ${ty}, ${tx} ${ty}`, box });
    }
  }
  if (paths.length === 0) return null;

  return (
    <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1} style={{ zIndex: 1000 }}>
      <defs>
        <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill={COLOR} />
        </marker>
      </defs>
      {paths.map((p) => (
        <g key={p.key}>
          <rect
            x={p.box.x}
            y={p.box.y}
            width={p.box.w}
            height={p.box.h}
            rx={3 / zoom}
            fill="rgba(59,130,246,0.08)"
            stroke={COLOR}
            strokeWidth={sw}
          />
          <path d={p.d} fill="none" stroke={COLOR} strokeWidth={sw} markerEnd="url(#flow-arrow)" opacity={0.9} />
        </g>
      ))}
    </svg>
  );
}
