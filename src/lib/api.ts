import type {
  CanvasStatePayload,
  CommentPin,
  Frame,
  PageMeta,
  TasteDigest,
} from '@shared/types';

export const api = {
  async getCanvas(): Promise<CanvasStatePayload> {
    const res = await fetch('/api/canvas');
    if (!res.ok) throw new Error('Failed to load canvas');
    return res.json();
  },

  async renameCanvas(name: string): Promise<void> {
    await fetch('/api/canvas', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  },

  async updateTokens(tokens: string): Promise<void> {
    await fetch('/api/tokens', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tokens }),
    });
  },

  async updateDesignMd(designMd: string): Promise<void> {
    await fetch('/api/design-md', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ designMd }),
    });
  },

  async createPage(name: string): Promise<PageMeta> {
    const res = await fetch('/api/pages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) throw new Error('Failed to create page');
    return res.json();
  },

  async deletePage(id: string): Promise<void> {
    await fetch(`/api/pages/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async createFrame(input: Partial<Omit<Frame, 'zIndex'>>): Promise<Frame> {
    const res = await fetch('/api/frames', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error('Failed to create frame');
    return res.json();
  },

  async generateFrame(input: {
    pageId?: string;
    prompt: string;
    width?: number;
    height?: number;
  }): Promise<Frame> {
    const res = await fetch('/api/frames/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error('Failed to start generation');
    return res.json();
  },

  async promptFrame(
    id: string,
    input: { prompt: string; selector?: string; elementTag?: string; elementHtml?: string; baseHtml?: string },
  ): Promise<void> {
    const res = await fetch(`/api/frames/${encodeURIComponent(id)}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error('Failed to start edit');
  },

  async duplicateFrame(id: string): Promise<Frame> {
    const res = await fetch(`/api/frames/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error('Failed to duplicate frame');
    return res.json();
  },

  async updateFrame(id: string, patch: Partial<Omit<Frame, 'id'>>): Promise<Frame> {
    const res = await fetch(`/api/frames/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error('Failed to update frame');
    return res.json();
  },

  async deleteFrame(id: string): Promise<void> {
    await fetch(`/api/frames/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async addComment(input: {
    pageId: string;
    frameId?: string;
    x: number;
    y: number;
    relX?: number;
    relY?: number;
    selector?: string;
    elementTag?: string;
    text: string;
    status?: CommentPin['status'];
  }): Promise<CommentPin> {
    const res = await fetch('/api/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error('Failed to add comment');
    return res.json();
  },

  async updateComment(
    id: string,
    patch: { text?: string; resolved?: boolean; status?: CommentPin['status']; reply?: string },
  ): Promise<CommentPin> {
    const res = await fetch(`/api/comments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error('Failed to update comment');
    return res.json();
  },

  async runComment(id: string): Promise<{ comment: CommentPin; frame: Frame }> {
    const res = await fetch(`/api/comments/${encodeURIComponent(id)}/run`, { method: 'POST' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to run annotation' }));
      throw new Error(err.error ?? 'Failed to run annotation');
    }
    return res.json();
  },

  async getAiPerf(): Promise<{
    entries: {
      timestamp: string;
      provider: string;
      model: string;
      note: string;
      firstByteMs: number | null;
      totalMs: number;
      promptChars: number;
      outputChars: number;
      ok: boolean;
    }[];
    summary: Record<string, { runs: number; avgTotalMs: number; avgFirstByteMs: number | null; avgLlmMs: number }>;
  }> {
    const res = await fetch('/api/ai/perf');
    return res.json();
  },

  async getAiConfig(): Promise<{
    configured: boolean;
    provider?:
      | 'command-code-cli'
      | 'opencode-cli'
      | 'claude-cli'
      | 'gemini-cli'
      | 'codex-cli'
      | 'openai'
      | 'anthropic'
      | 'gemini'
      | 'openrouter';
    model?: string;
    availableClis?: string[];
    defaults: Record<string, string>;
  }> {
    const res = await fetch('/api/ai/config');
    return res.json();
  },

  async saveAiConfig(input: {
    provider:
      | 'command-code-cli'
      | 'opencode-cli'
      | 'claude-cli'
      | 'gemini-cli'
      | 'codex-cli'
      | 'openai'
      | 'anthropic'
      | 'gemini'
      | 'openrouter';
    model?: string;
    apiKey?: string;
  }): Promise<{ configured: boolean; provider?: string; model?: string }> {
    const res = await fetch('/api/ai/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error('Failed to save AI config');
    return res.json();
  },

  async deleteComment(id: string): Promise<void> {
    await fetch(`/api/comments/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async extractTasteUrl(url: string, applyTokens = true, deepAi = true): Promise<TasteDigest> {
    const res = await fetch('/api/taste/extract-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, applyTokens, deepAi }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Extraction failed' }));
      throw new Error(err.error ?? 'Extraction failed');
    }
    return res.json();
  },

  async extractTasteImage(
    title: string,
    colors: { hex: string; share: number }[],
    applyTokens = true,
  ): Promise<TasteDigest> {
    const res = await fetch('/api/taste/extract-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, colors, applyTokens }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Extraction failed' }));
      throw new Error(err.error ?? 'Extraction failed');
    }
    return res.json();
  },
};
