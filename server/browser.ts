import fs from 'node:fs';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';

const CANDIDATE_PATHS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((p): p is string => Boolean(p));

export function findChromiumExecutable(): string | null {
  for (const candidate of CANDIDATE_PATHS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// One shared headless browser: launching Chrome costs ~1–3s, a new context ~20ms. It closes after a minute idle.
const IDLE_CLOSE_MS = 60_000;
let shared: Promise<Browser> | null = null;
let active = 0;
let idleTimer: NodeJS.Timeout | null = null;

function launch(): Promise<Browser> {
  const executablePath = findChromiumExecutable();
  if (!executablePath) {
    return Promise.reject(
      new Error('No Chromium browser found. Install Google Chrome or set CHROME_PATH in your environment.'),
    );
  }
  const p = chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  p.then(
    (b) => b.on('disconnected', () => {
      if (shared === p) shared = null;
    }),
    () => {
      if (shared === p) shared = null;
    },
  );
  return p;
}

function scheduleIdleClose() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (active > 0 || !shared) return;
    const p = shared;
    shared = null;
    void p.then((b) => b.close()).catch(() => undefined);
  }, IDLE_CLOSE_MS);
}

/** Start the shared browser ahead of time (e.g. when an AI request begins) so measuring is instant later. */
export function warmHeadlessBrowser(): void {
  if (!findChromiumExecutable()) return;
  shared ??= launch();
  shared.catch(() => undefined);
  scheduleIdleClose();
}

export async function withHeadlessBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
  shared ??= launch();
  active += 1;
  // Contexts opened by this call are closed even if `fn` throws, so the shared browser never leaks them.
  const opened: BrowserContext[] = [];
  try {
    const browser = await shared;
    const scoped = new Proxy(browser, {
      get(target, prop, receiver) {
        if (prop === 'newContext') {
          return async (...args: Parameters<Browser['newContext']>) => {
            const ctx = await target.newContext(...args);
            opened.push(ctx);
            return ctx;
          };
        }
        if (prop === 'close') return async () => undefined; // never close the shared browser from a caller
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return await fn(scoped);
  } finally {
    await Promise.all(opened.map((c) => c.close().catch(() => undefined)));
    active -= 1;
    scheduleIdleClose();
  }
}
