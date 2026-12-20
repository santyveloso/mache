import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { APP_SLUG } from '../shared/constants.js';
import type { TasteDigest, WsServerEvent } from '../shared/types.js';
import { screenshotFrame } from './screenshot.js';
import type { FileStorage } from './storage.js';
import { extractTasteFromUrl } from './taste.js';

export type BroadcastFn = (event: WsServerEvent) => void;
export type MaterializeTasteFn = (digest: TasteDigest, applyTokens?: boolean) => Promise<TasteDigest>;

function buildMcpServer(
  storage: FileStorage,
  broadcast: BroadcastFn,
  materializeTaste: MaterializeTasteFn,
): McpServer {
  const server = new McpServer({
    name: APP_SLUG,
    version: '0.2.0',
  });

  const emitActivity = (tool: string, summary: string) => {
    broadcast({
      type: 'agent:activity',
      payload: { tool, summary, timestamp: Date.now() },
    });
  };

  const withActiveFrame = async <T>(id: string, label: string, fn: () => Promise<T>): Promise<T> => {
    broadcast({ type: 'frame:agent-active', payload: { id, label } });
    try {
      return await fn();
    } finally {
      setTimeout(() => {
        broadcast({ type: 'frame:agent-active', payload: { id: null } });
      }, 120);
    }
  };

  server.tool(
    'get_canvas',
    'Get canvas metadata, pages, and frames (without full HTML bodies).',
    { pageId: z.string().optional().describe('Optional page ID filter') },
    async ({ pageId }) => {
      const canvas = await storage.getCanvas();
      const frames = (pageId ? canvas.frames.filter((f) => f.pageId === pageId) : canvas.frames).map(
        ({ html: _html, ...meta }) => meta,
      );
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { name: canvas.name, workspaceDir: canvas.workspaceDir, pages: canvas.pages, frames },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.tool(
    'get_frame',
    'Read a single frame including its HTML/CSS source.',
    { id: z.string().describe('Frame ID') },
    async ({ id }) => {
      const frame = await storage.getFrame(id);
      if (!frame) return { isError: true, content: [{ type: 'text', text: `Frame "${id}" not found.` }] };
      return { content: [{ type: 'text', text: JSON.stringify(frame, null, 2) }] };
    },
  );

  server.tool(
    'create_frame',
    'Create a new HTML/CSS frame on the canvas. Shared tokens.css is automatically injected.',
    {
      name: z.string().describe('Human-readable frame title'),
      html: z.string().describe('HTML/CSS markup for the frame body (may include <style> tags)'),
      pageId: z.string().optional().describe('Target page ID'),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      background: z.string().optional(),
    },
    async (input) => {
      const frame = await storage.createFrame(input);
      broadcast({ type: 'frame:upsert', payload: frame, source: 'agent' });
      emitActivity('create_frame', `Created "${frame.name}" (${frame.width}×${frame.height})`);
      return { content: [{ type: 'text', text: JSON.stringify(frame, null, 2) }] };
    },
  );

  server.tool(
    'update_frame',
    'Update an existing frame’s HTML/CSS, name, position, or dimensions.',
    {
      id: z.string().describe('Frame ID to update'),
      name: z.string().optional(),
      html: z.string().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      background: z.string().optional(),
    },
    async ({ id, ...patch }) => {
      return withActiveFrame(id, 'Drafting layers…', async () => {
        const frame = await storage.updateFrame(id, patch);
        if (!frame) return { isError: true, content: [{ type: 'text', text: `Frame "${id}" not found.` }] };
        broadcast({ type: 'frame:upsert', payload: frame, source: patch.html !== undefined ? 'agent' : 'user' });
        emitActivity('update_frame', `Updated "${frame.name}"`);
        return { content: [{ type: 'text', text: JSON.stringify(frame, null, 2) }] };
      });
    },
  );

  server.tool(
    'delete_frame',
    'Delete a frame and its HTML file from the canvas.',
    { id: z.string().describe('Frame ID to delete') },
    async ({ id }) => {
      const deleted = await storage.deleteFrame(id);
      if (!deleted) return { isError: true, content: [{ type: 'text', text: `Frame "${id}" not found.` }] };
      broadcast({ type: 'frame:delete', payload: { id } });
      emitActivity('delete_frame', `Deleted frame "${id}"`);
      return { content: [{ type: 'text', text: `Deleted frame "${id}".` }] };
    },
  );

  server.tool(
    'screenshot_frame',
    'Render a frame to PNG using headless Chrome so you can visually inspect your work.',
    { id: z.string().describe('Frame ID to screenshot') },
    async ({ id }) => {
      const frame = await storage.getFrame(id);
      if (!frame) return { isError: true, content: [{ type: 'text', text: `Frame "${id}" not found.` }] };
      const tokens = await storage.getTokens();
      const png = await screenshotFrame(frame, tokens);
      emitActivity('screenshot_frame', `Inspected "${frame.name}"`);
      return {
        content: [
          { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
        ],
      };
    },
  );

  server.tool(
    'get_tokens',
    'Read the shared tokens.css file injected into every frame.',
    {},
    async () => ({ content: [{ type: 'text', text: await storage.getTokens() }] }),
  );

  server.tool(
    'update_tokens',
    'Replace the shared tokens.css file injected into every frame.',
    { tokens: z.string().describe('Full CSS content for tokens.css') },
    async ({ tokens }) => {
      const updated = await storage.updateTokens(tokens);
      broadcast({ type: 'tokens:update', payload: { tokens: updated } });
      emitActivity('update_tokens', 'Updated shared tokens.css');
      return { content: [{ type: 'text', text: 'Updated tokens.css.' }] };
    },
  );

  server.tool(
    'get_design_md',
    'Read workspace DESIGN.md containing style rules and guidance.',
    {},
    async () => ({ content: [{ type: 'text', text: await storage.getDesignMd() }] }),
  );

  server.tool(
    'update_design_md',
    'Replace workspace DESIGN.md.',
    { content: z.string().describe('Markdown content for DESIGN.md') },
    async ({ content }) => {
      const updated = await storage.updateDesignMd(content);
      broadcast({ type: 'designmd:update', payload: { designMd: updated } });
      emitActivity('update_design_md', 'Updated DESIGN.md');
      return { content: [{ type: 'text', text: 'Updated DESIGN.md.' }] };
    },
  );

  server.tool(
    'list_comments',
    'List pinned comments on the canvas (optionally filtered by pageId).',
    { pageId: z.string().optional() },
    async ({ pageId }) => ({
      content: [{ type: 'text', text: JSON.stringify(await storage.listComments(pageId), null, 2) }],
    }),
  );

  server.tool(
    'add_comment',
    'Pin a comment on the canvas.',
    {
      x: z.number(),
      y: z.number(),
      text: z.string(),
      pageId: z.string().optional(),
      author: z.string().optional(),
    },
    async (input) => {
      const pin = await storage.addComment({ ...input, author: input.author ?? 'Agent' });
      broadcast({ type: 'comment:upsert', payload: pin });
      emitActivity('add_comment', `Pinned note: "${pin.text.slice(0, 36)}"`);
      return { content: [{ type: 'text', text: JSON.stringify(pin, null, 2) }] };
    },
  );

  server.tool(
    'get_pending_feedback',
    'Return all open or queued user annotations (with target frameId, optional element selector, and frame name) so you can apply their requested edits in real time.',
    { pageId: z.string().optional() },
    async ({ pageId }) => {
      const [comments, canvas] = await Promise.all([storage.listComments(pageId), storage.getCanvas()]);
      const pending = comments
        .filter((c) => c.status === 'queued' || c.status === 'open')
        .map((c) => {
          const frame = c.frameId ? canvas.frames.find((f) => f.id === c.frameId) : undefined;
          return {
            ...c,
            frameName: frame?.name ?? null,
          };
        });
      return { content: [{ type: 'text', text: JSON.stringify(pending, null, 2) }] };
    },
  );

  server.tool(
    'resolve_comment',
    'Update or resolve an annotation after applying feedback. Include a short reply explaining what you changed.',
    {
      id: z.string(),
      resolved: z.boolean().default(true),
      reply: z.string().optional().describe('Short summary of the change made'),
    },
    async ({ id, resolved, reply }) => {
      const pin = await storage.updateComment(id, {
        resolved,
        status: resolved ? 'resolved' : 'open',
        ...(reply ? { reply } : {}),
      });
      if (!pin) return { isError: true, content: [{ type: 'text', text: `Comment "${id}" not found.` }] };
      broadcast({ type: 'comment:upsert', payload: pin });
      if (resolved) emitActivity('resolve_comment', reply ? reply.slice(0, 60) : `Resolved note ${id}`);
      return { content: [{ type: 'text', text: JSON.stringify(pin, null, 2) }] };
    },
  );

  server.tool(
    'extract_taste',
    'Measure a live website URL, create a Taste page with Palette/Fonts/Type scale/Rules frames, update DESIGN.md, and return the full taste digest so you can build matching Signature/Element/Application frames.',
    {
      url: z.string().describe('Website URL to measure'),
      applyTokens: z.boolean().optional().default(true).describe('Append --taste-* tokens to tokens.css'),
    },
    async ({ url, applyTokens }) => {
      emitActivity('extract_taste', `Measuring ${url}…`);
      const digest = await extractTasteFromUrl(url, storage.workspaceDir);
      const saved = await materializeTaste(digest, applyTokens);
      emitActivity('extract_taste', `Extracted taste from ${saved.title}`);
      return { content: [{ type: 'text', text: JSON.stringify(saved, null, 2) }] };
    },
  );

  server.tool(
    'get_taste_digest',
    'Return the latest extracted taste digest.',
    {},
    async () => {
      const digest = await storage.getTaste();
      if (!digest) return { content: [{ type: 'text', text: 'No taste extracted yet.' }] };
      return { content: [{ type: 'text', text: JSON.stringify(digest, null, 2) }] };
    },
  );

  return server;
}

export function createMcpHandler(
  storage: FileStorage,
  broadcast: BroadcastFn,
  materializeTaste: MaterializeTasteFn,
) {
  return async (req: Request, res: Response) => {
    const server = buildMcpServer(storage, broadcast, materializeTaste);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : 'Internal MCP error',
          },
          id: null,
        });
      }
    }
  };
}
