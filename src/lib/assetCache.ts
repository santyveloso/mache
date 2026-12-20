/** Data URLs for uploaded images, for sandboxed frames that can't fetch /api/assets themselves. */
const cache = new Map<string, Promise<string | null>>();

function load(url: string): Promise<string | null> {
  let p = cache.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? r.blob() : null))
      .then(
        (blob) =>
          blob &&
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          }),
      )
      .catch(() => null);
    cache.set(url, p);
  }
  return p;
}

/** Answer a frame's `mache:resolve-assets` request. */
export async function answerAssetRequest(win: Window | null | undefined, frameId: string, urls: unknown) {
  if (!win || !Array.isArray(urls)) return;
  const valid = urls.filter((u): u is string => typeof u === 'string' && /^\/api\/assets\/[\w.-]+$/.test(u)).slice(0, 50);
  const entries = await Promise.all(valid.map(async (u) => [u, await load(u)] as const));
  const map = Object.fromEntries(entries.filter(([, v]) => v));
  if (Object.keys(map).length) win.postMessage({ type: 'mache:assets', frameId, map }, '*');
}
