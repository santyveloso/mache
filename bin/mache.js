#!/usr/bin/env node
// mache [folder] [--port 4310] [--no-open]
// Opens a folder as a Mâché workspace: starts the server on it and opens the browser.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

if (args.includes('-h') || args.includes('--help')) {
  console.log(`Usage: mache [folder] [--port <n>] [--no-open]

Opens <folder> (default: current folder) as a Mâché workspace. Frames are plain
HTML files in <folder>/frames, tokens live in <folder>/tokens.css. An empty or
missing folder is set up for you.`);
  process.exit(0);
}

const portFlag = args.indexOf('--port');
const wantedPort = portFlag >= 0 ? Number(args[portFlag + 1]) : 4310;
const noOpen = args.includes('--no-open');
const folderArg = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '--port');
const workspace = path.resolve(folderArg ?? '.');

const serverEntry = path.join(root, 'dist-server', 'server', 'index.js');
if (!fs.existsSync(serverEntry) || !fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  console.error(`Mâché isn't built yet. Run this once in ${root}:\n\n  pnpm install && pnpm build\n`);
  process.exit(1);
}
fs.mkdirSync(workspace, { recursive: true });

function isFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

let port = Number.isFinite(wantedPort) && wantedPort > 0 ? wantedPort : 4310;
for (let i = 0; i < 20 && !(await isFree(port)); i += 1) port += 1;

const url = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, [serverEntry], {
  cwd: root,
  stdio: ['inherit', 'pipe', 'inherit'],
  env: { ...process.env, NODE_ENV: 'production', WORKSPACE_DIR: workspace, MACHE_PORT: String(port) },
});

let opened = false;
child.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
  if (!opened && /listening on/i.test(String(chunk))) {
    opened = true;
    console.log(`\n  Workspace: ${workspace}\n  Open:      ${url}\n`);
    if (!noOpen) {
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
      const cmdArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
      spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).unref();
    }
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 0));
