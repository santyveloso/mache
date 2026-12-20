import { HIDDEN_LAYER_CSS } from '../shared/constants.js';
import type { Frame } from '../shared/types.js';
import { withHeadlessBrowser } from './browser.js';

// Headless renders load uploaded images from the running server (frames use root-relative /api/assets/… URLs).
let assetBase: string | null = null;
export function setAssetBase(url: string): void {
  assetBase = url.replace(/\/$/, '') + '/';
}

function withBase(doc: string): string {
  return assetBase ? doc.replace('<head>', `<head>\n    <base href="${assetBase}" />`) : doc;
}

export function buildDocument(tokens: string, html: string, background?: string, title?: string): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />${title ? `
    <title>${title.replace(/[<>&"]/g, '')}</title>` : ''}
    <style>
      html, body { margin: 0; padding: 0; background: ${background ?? '#ffffff'}; }
      ${tokens}
      ${HIDDEN_LAYER_CSS}
    </style>
  </head>
  <body>${html}</body>
</html>`;
}

export async function screenshotFrame(
  frame: Pick<Frame, 'width' | 'height' | 'html' | 'background'>,
  tokens: string,
  scale?: number,
): Promise<Buffer> {
  return withHeadlessBrowser(async (browser) => {
    const context = await browser.newContext({
      viewport: {
        width: Math.min(1920, Math.max(120, Math.round(frame.width))),
        height: Math.min(2400, Math.max(100, Math.round(frame.height))),
      },
      deviceScaleFactor: scale ?? (frame.width > 1200 ? 1 : 2),
    });
    const page = await context.newPage();
    await page.setContent(withBase(buildDocument(tokens, frame.html, frame.background)), {
      waitUntil: 'networkidle',
      timeout: 8000,
    }).catch(() => undefined);
    await page.waitForTimeout(150);
    const buffer = await page.screenshot({ type: 'png' });
    await context.close();
    return buffer;
  });
}

/** Render a frame at its width and return the content height, so generated frames are not cut off. */
export async function measureFrameHeight(
  html: string,
  width: number,
  tokens: string,
  background?: string,
): Promise<number | null> {
  try {
    return await withHeadlessBrowser(async (browser) => {
      const context = await browser.newContext({ viewport: { width: Math.round(width), height: 400 } });
      const page = await context.newPage();
      await page
        .setContent(withBase(buildDocument(tokens, html, background)), { waitUntil: 'load', timeout: 8000 })
        .catch(() => undefined);
      await page.waitForTimeout(150);
      // Measure the laid-out content, not the viewport: 100vh/min-height rules would otherwise just echo 400.
      const height = await page.evaluate(() => {
        let bottom = 0;
        for (const el of Array.from(document.body.querySelectorAll('*'))) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) bottom = Math.max(bottom, r.bottom + window.scrollY);
        }
        return Math.ceil(bottom);
      });
      await context.close();
      return height > 0 ? height : null;
    });
  } catch {
    return null;
  }
}
