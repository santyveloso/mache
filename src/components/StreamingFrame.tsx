import type { StreamFramePayload } from '@shared/types';
import { useEffect, useMemo, useRef } from 'react';
import { buildFrameSrcDoc } from '../lib/iframeBridge';

/**
 * Read-only iframe that shows HTML while the model is still writing it. The document is created once; every update
 * swaps the body in place through the bridge (`mache:stream-html`), so the preview grows without reloading or flashing.
 */
export function StreamIframe({ streamKey, html, tokens }: { streamKey: string; html: string; tokens: string }) {
  const ref = useRef<HTMLIFrameElement | null>(null);
  const loaded = useRef(false);
  const latest = useRef(html);
  latest.current = html;

  // Built once per stream: later HTML arrives by postMessage.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const srcDoc = useMemo(() => buildFrameSrcDoc(`stream:${streamKey}`, tokens, '', false, 0), [streamKey, tokens]);

  useEffect(() => {
    if (!loaded.current) return;
    ref.current?.contentWindow?.postMessage(
      { type: 'mache:stream-html', frameId: `stream:${streamKey}`, html },
      '*',
    );
  }, [html, streamKey]);

  return (
    <iframe
      ref={ref}
      title="Generating"
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      onLoad={() => {
        loaded.current = true;
        ref.current?.contentWindow?.postMessage(
          { type: 'mache:stream-html', frameId: `stream:${streamKey}`, html: latest.current },
          '*',
        );
      }}
      className="pointer-events-none h-full w-full border-0"
    />
  );
}

/** A frame that doesn't exist yet: drawn in its final slot while the AI writes it. */
export function GhostFrame({
  stream,
  tokens,
  zoom,
}: {
  stream: StreamFramePayload;
  tokens: string;
  zoom: number;
}) {
  return (
    <div
      style={{ left: stream.x, top: stream.y, width: stream.width, height: stream.height }}
      className="pointer-events-none absolute"
      data-stream-key={stream.key}
    >
      <div
        style={{ transform: `scale(${1 / Math.max(zoom, 0.5)})`, transformOrigin: 'bottom left' }}
        className="absolute -top-6 left-0 flex items-center gap-2 text-[11px] font-medium whitespace-nowrap text-[#3b82f6]"
      >
        <span>{stream.name}</span>
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[#3b82f6]" />
      </div>
      <div
        style={{ background: stream.background }}
        className="h-full w-full overflow-hidden rounded-[2px] shadow-[0_0_0_1.5px_rgba(59,130,246,0.55),0_8px_30px_rgba(59,130,246,0.12)]"
      >
        <StreamIframe streamKey={stream.key} html={stream.html} tokens={tokens} />
      </div>
    </div>
  );
}
