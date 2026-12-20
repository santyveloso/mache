# Mâché

A local-first, Git-friendly open-source design canvas for humans and AI agents.
Every frame is a plain HTML/CSS file on disk sharing one `tokens.css`, synced live over WebSocket and exposed via a built-in **MCP** server.

## Quickstart

```bash
pnpm install
pnpm dev
pnpm test   # Bridge v2 DOM ops (Vitest + happy-dom)
```

Ports can be changed with `MACHE_PORT` (API, default 4310) and `MACHE_HOST` (default `127.0.0.1`, loopback only).

- **Canvas UI:** `http://localhost:4300`
- **API / WebSocket:** `http://localhost:4310`
- **MCP Endpoint:** `http://localhost:4310/mcp`
- **Workspace files:** `./workspace/` (override with `WORKSPACE_DIR=/path/to/dir`)

## File-First Storage

```text
workspace/
├── canvas.json          # Frame names, positions, sizes, z-index
├── tokens.css           # Shared CSS variables injected into every frame
└── frames/
    ├── hero-desktop.html
    └── token-card.html
```

Edit any file in your IDE, run `git checkout`, or let an AI agent edit via MCP — the canvas reloads automatically.

## MCP Tools

Connect Claude Code, Cursor, Codex, or Antigravity to `http://localhost:4310/mcp`:

- `get_canvas` — list frames and metadata
- `get_frame` — read a frame's HTML/CSS
- `create_frame` — create a new frame on the canvas
- `update_frame` — update HTML/CSS, name, position, or size
- `delete_frame` — remove a frame and its HTML file
- `get_tokens` / `update_tokens` — read or replace shared `tokens.css`
