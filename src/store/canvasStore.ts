import type {
  AiReview,
  CanvasStatePayload,
  CommentPin,
  Frame,
  FrameInteractionMode,
  GuideLine,
  LayerNode,
  PageMeta,
  SelectedElement,
  StreamFramePayload,
  TasteDigest,
  ToolMode,
  WsServerEvent,
} from '@shared/types';
import { create } from 'zustand';
import type { LogoId } from '../components/Logos';
import { api } from '../lib/api';

interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

interface ActivityToast {
  tool: string;
  summary: string;
  timestamp: number;
}

type HistorySnapshot = Frame;

function readStoredLogo(): LogoId {
  const v = localStorage.getItem('mache:logo');
  if (v === 'peel' || v === 'crease' || v === 'weave' || v === 'mold' || v === 'deckle') return v;
  return 'peel';
}

function readStoredDark(): boolean {
  return localStorage.getItem('mache:dark') === '1';
}

interface CanvasStore {
  name: string;
  workspaceDir: string;
  tokens: string;
  designMd: string;
  pages: PageMeta[];
  activePageId: string;
  frames: Frame[];
  comments: CommentPin[];
  taste: TasteDigest | null;
  connected: boolean;
  loading: boolean;

  selectedId: string | null;
  selectedIds: string[];
  frameMode: FrameInteractionMode;
  selectedElement: SelectedElement | null;
  /** All selected element mids in the selected element's frame (primary first; Shift+click adds). */
  selectedMids: string[];
  /** AI changes waiting for Accept / Revert. */
  reviews: AiReview[];
  /** Flow links per frame, as reported by each iframe (document coordinates inside the frame). */
  frameLinks: Record<string, { target: string; x: number; y: number; w: number; h: number }[]>;
  /** Frame shown in Present mode. */
  presentFrameId: string | null;
  setPresentFrameId: (id: string | null) => void;
  /** Which overlay is open: Ship dialog, Present (clickable prototype) or the ⌘K palette. */
  overlay: 'ship' | 'present' | 'palette' | null;
  setOverlay: (overlay: CanvasStore['overlay']) => void;
  /** Open right-click menu, in screen coordinates. */
  contextMenu: { x: number; y: number; kind: 'element' | 'frame'; frameId: string } | null;
  /** Live layer tree per frame, reported by each iframe (Bridge v2). */
  frameTrees: Record<string, LayerNode[]>;
  agentActiveFrameId: string | null;
  agentActiveLabel: string | null;
  agentPhase: 'thinking' | 'writing' | null;
  agentChars: number;
  /** Frames being generated right now, keyed by stream key (ghosts or live placeholders). */
  streamFrames: Record<string, StreamFramePayload>;
  /** In-progress streamed HTML patches applied live to an existing frame before final commit. */
  livePatches: Record<string, string>;
  /** Frame IDs whose local in-frame HTML edits are waiting on the debounced server save. */
  dirtyHtmlFrames: Record<string, true>;
  setFrameHtmlDirty: (id: string, dirty: boolean) => void;
  revealByFrame: Record<string, { nonce: number; html: string }>;
  activeCommentId: string | null;

  tool: ToolMode;
  viewport: Viewport;
  smoothViewport: boolean;
  guides: GuideLine[];

  leftOpen: boolean;
  rightOpen: boolean;
  darkMode: boolean;
  logoId: LogoId;
  tasteModalOpen: boolean;
  logoModalOpen: boolean;
  activity: ActivityToast | null;

  past: HistorySnapshot[][];
  future: HistorySnapshot[][];
  historyVersion: number;

  connect: () => () => void;
  applyCanvas: (payload: CanvasStatePayload) => void;
  setActivePageId: (id: string) => void;
  createPage: (name: string) => Promise<void>;
  deletePage: (id: string) => Promise<void>;

  setTool: (tool: ToolMode) => void;
  selectFrame: (id: string | null) => void;
  setSelectedIds: (ids: string[]) => void;
  toggleSelectFrame: (id: string) => void;
  setFrameMode: (mode: FrameInteractionMode) => void;
  setSelectedElement: (el: SelectedElement | null) => void;
  setSelectedMids: (mids: string[]) => void;
  setContextMenu: (menu: CanvasStore['contextMenu']) => void;
  setFrameTree: (frameId: string, nodes: LayerNode[]) => void;
  setActiveCommentId: (id: string | null) => void;
  triggerReveal: (id: string) => void;

  setViewport: (next: Viewport | ((prev: Viewport) => Viewport), smooth?: boolean) => void;
  fitToScreen: (containerWidth: number, containerHeight: number) => void;
  setGuides: (guides: GuideLine[]) => void;

  toggleLeft: () => void;
  toggleRight: () => void;
  toggleDarkMode: () => void;
  setLogoId: (id: LogoId) => void;
  setTasteModalOpen: (open: boolean) => void;
  setLogoModalOpen: (open: boolean) => void;

  pushHistory: () => void;
  undo: () => Promise<void>;
  redo: () => Promise<void>;

  renameCanvas: (name: string) => Promise<void>;
  updateTokensLocal: (tokens: string) => void;
  saveTokens: (tokens: string) => Promise<void>;
  updateDesignMdLocal: (designMd: string) => void;
  saveDesignMd: (designMd: string) => Promise<void>;

  createFrame: (input?: Partial<Omit<Frame, 'id' | 'zIndex'>>) => Promise<Frame>;
  duplicateFrame: (id: string) => Promise<void>;
  updateFrameLocal: (id: string, patch: Partial<Frame>) => void;
  commitFrame: (id: string, patch: Partial<Omit<Frame, 'id'>>) => Promise<void>;
  deleteFrame: (id: string) => Promise<void>;

  addComment: (input: {
    x: number;
    y: number;
    frameId?: string;
    relX?: number;
    relY?: number;
    selector?: string;
    elementTag?: string;
    elementHtml?: string;
    text: string;
    status?: CommentPin['status'];
  }) => Promise<CommentPin>;
  queueComment: (id: string) => Promise<void>;
  runComment: (id: string) => Promise<void>;
  toggleResolveComment: (id: string) => Promise<void>;
  deleteComment: (id: string) => Promise<void>;
}

const MAX_HISTORY = 40;
let activityTimer: number | null = null;
let smoothTimer: number | null = null;

function snapshotFrames(frames: Frame[]): HistorySnapshot[] {
  return frames.map((f) => ({ ...f, shader: f.shader ? { ...f.shader, colors: [...f.shader.colors] } : f.shader }));
}

async function syncFramesToServer(prev: Frame[], target: Frame[]): Promise<void> {
  const prevMap = new Map(prev.map((f) => [f.id, f]));
  const targetMap = new Map(target.map((f) => [f.id, f]));

  const ops: Promise<unknown>[] = [];

  for (const [id] of prevMap) {
    if (!targetMap.has(id)) {
      ops.push(api.deleteFrame(id).catch(() => undefined));
    }
  }

  for (const [id, snap] of targetMap) {
    const curr = prevMap.get(id);
    if (!curr) {
      ops.push(api.createFrame(snap).catch(() => undefined));
    } else if (
      curr.x !== snap.x ||
      curr.y !== snap.y ||
      curr.width !== snap.width ||
      curr.height !== snap.height ||
      curr.name !== snap.name ||
      curr.html !== snap.html ||
      curr.background !== snap.background ||
      JSON.stringify(curr.shader ?? null) !== JSON.stringify(snap.shader ?? null)
    ) {
      ops.push(api.updateFrame(id, snap).catch(() => undefined));
    }
  }

  await Promise.all(ops);
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
  name: 'Untitled Canvas',
  workspaceDir: '',
  tokens: '',
  designMd: '',
  pages: [{ id: 'main', name: 'Page 1' }],
  activePageId: 'main',
  frames: [],
  comments: [],
  taste: null,
  connected: false,
  loading: true,

  selectedId: null,
  selectedIds: [],
  frameMode: 'frame',
  selectedElement: null,
  selectedMids: [],
  reviews: [],
  frameLinks: {},
  presentFrameId: null,
  setPresentFrameId: (presentFrameId) => set({ presentFrameId }),
  overlay: null,
  setOverlay: (overlay) => set({ overlay }),
  contextMenu: null,
  frameTrees: {},
  agentActiveFrameId: null,
  agentActiveLabel: null,
  agentPhase: null,
  agentChars: 0,
  streamFrames: {},
  livePatches: {},
  dirtyHtmlFrames: {},
  setFrameHtmlDirty: (id, dirty) =>
    set((state) => {
      if (dirty) {
        if (state.dirtyHtmlFrames[id]) return state;
        return { dirtyHtmlFrames: { ...state.dirtyHtmlFrames, [id]: true } };
      }
      if (!state.dirtyHtmlFrames[id]) return state;
      const next = { ...state.dirtyHtmlFrames };
      delete next[id];
      return { dirtyHtmlFrames: next };
    }),
  revealByFrame: {},
  activeCommentId: null,

  tool: 'select',
  viewport: { x: 200, y: 110, zoom: 0.85 },
  smoothViewport: false,
  guides: [],

  leftOpen: true,
  rightOpen: true,
  darkMode: typeof window !== 'undefined' ? readStoredDark() : false,
  logoId: typeof window !== 'undefined' ? readStoredLogo() : 'peel',
  tasteModalOpen: false,
  logoModalOpen: false,
  activity: null,

  past: [],
  future: [],
  historyVersion: 0,

  applyCanvas: (payload) => {
    set((state) => {
      const pageExists = payload.pages.some((p) => p.id === state.activePageId);
      const activePageId = pageExists ? state.activePageId : (payload.pages[0]?.id ?? 'main');
      const stillExists =
        state.selectedId && payload.frames.some((f) => f.id === state.selectedId);
      return {
        name: payload.name,
        workspaceDir: payload.workspaceDir,
        tokens: payload.tokens,
        designMd: payload.designMd,
        pages: payload.pages,
        activePageId,
        frames: payload.frames,
        comments: payload.comments,
        taste: payload.taste,
        loading: false,
        selectedId: stillExists ? state.selectedId : null,
      };
    });
  },

  connect: () => {
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    api
      .getCanvas()
      .then((payload) => {
        if (!closed) get().applyCanvas(payload);
      })
      .catch(() => undefined);

    const openSocket = () => {
      if (closed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

      ws.onopen = () => set({ connected: true });
      ws.onclose = () => {
        set({ connected: false });
        if (!closed) reconnectTimer = window.setTimeout(openSocket, 1500);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as WsServerEvent;
          if (msg.type === 'canvas:sync') {
            get().applyCanvas(msg.payload);
          } else if (msg.type === 'frame:upsert') {
            set((state) => {
              const exists = state.frames.some((f) => f.id === msg.payload.id);
              const past =
                msg.source === 'agent'
                  ? [...state.past.slice(-(MAX_HISTORY - 1)), snapshotFrames(state.frames)]
                  : state.past;
              const future = msg.source === 'agent' ? [] : state.future;
              const frames = exists
                ? state.frames.map((f) => (f.id === msg.payload.id ? msg.payload : f))
                : [...state.frames, msg.payload];
              // Only play the full-reload drafting reveal for brand-new agent frames; edits to existing frames
              // patch the live DOM directly without reloading or flashing blank.
              const revealByFrame =
                msg.source === 'agent' && !exists
                  ? { ...state.revealByFrame, [msg.payload.id]: { nonce: Date.now(), html: msg.payload.html } }
                  : state.revealByFrame;
              let livePatches = state.livePatches;
              if (msg.payload.id in state.livePatches) {
                livePatches = { ...state.livePatches };
                delete livePatches[msg.payload.id];
              }
              return {
                past,
                future,
                frames: frames.sort((a, b) => a.zIndex - b.zIndex),
                revealByFrame,
                livePatches,
              };
            });
          } else if (msg.type === 'frame:live-patch') {
            set((state) => {
              const { id, html } = msg.payload;
              if (html === null) {
                if (!(id in state.livePatches)) return state;
                const next = { ...state.livePatches };
                delete next[id];
                return { livePatches: next };
              }
              return { livePatches: { ...state.livePatches, [id]: html } };
            });
          } else if (msg.type === 'frame:delete') {
            set((state) => {
              const livePatches = { ...state.livePatches };
              delete livePatches[msg.payload.id];
              return {
                frames: state.frames.filter((f) => f.id !== msg.payload.id),
                selectedId: state.selectedId === msg.payload.id ? null : state.selectedId,
                selectedElement:
                  state.selectedElement?.frameId === msg.payload.id ? null : state.selectedElement,
                frameTrees: Object.fromEntries(
                  Object.entries(state.frameTrees).filter(([id]) => id !== msg.payload.id),
                ),
                livePatches,
              };
            });
          } else if (msg.type === 'frame:agent-active') {
            set({
              agentActiveFrameId: msg.payload.id,
              agentActiveLabel: msg.payload.label ?? null,
              agentPhase: msg.payload.id ? (msg.payload.phase ?? null) : null,
              agentChars: msg.payload.id ? (msg.payload.chars ?? 0) : 0,
            });
          } else if (msg.type === 'frame:stream') {
            set((state) => ({ streamFrames: { ...state.streamFrames, [msg.payload.key]: msg.payload } }));
          } else if (msg.type === 'reviews:sync') {
            set({ reviews: msg.payload.reviews });
          } else if (msg.type === 'frame:stream-end') {
            set((state) => {
              const next = { ...state.streamFrames };
              for (const k of msg.payload.keys) delete next[k];
              return { streamFrames: next };
            });
          } else if (msg.type === 'page:sync') {
            set((state) => ({
              pages: msg.payload.pages,
              activePageId: msg.payload.pages.some((p) => p.id === state.activePageId)
                ? state.activePageId
                : (msg.payload.pages[0]?.id ?? 'main'),
            }));
          } else if (msg.type === 'comment:upsert') {
            set((state) => {
              const exists = state.comments.some((c) => c.id === msg.payload.id);
              const isResolved = msg.payload.resolved || msg.payload.status === 'resolved';
              return {
                comments: exists
                  ? state.comments.map((c) => (c.id === msg.payload.id ? msg.payload : c))
                  : [...state.comments, msg.payload],
                activeCommentId:
                  isResolved && state.activeCommentId === msg.payload.id ? null : state.activeCommentId,
              };
            });
          } else if (msg.type === 'comment:delete') {
            set((state) => ({
              comments: state.comments.filter((c) => c.id !== msg.payload.id),
              activeCommentId: state.activeCommentId === msg.payload.id ? null : state.activeCommentId,
            }));
          } else if (msg.type === 'tokens:update') {
            set({ tokens: msg.payload.tokens });
          } else if (msg.type === 'designmd:update') {
            set({ designMd: msg.payload.designMd });
          } else if (msg.type === 'taste:update') {
            set((state) => {
              const now = Date.now();
              const nextReveal = { ...state.revealByFrame };
              if (msg.payload.taste.pageId) {
                for (const f of state.frames) {
                  if (f.pageId === msg.payload.taste.pageId) {
                    nextReveal[f.id] = { nonce: now, html: f.html };
                  }
                }
              }
              return { taste: msg.payload.taste, revealByFrame: nextReveal };
            });
          } else if (msg.type === 'agent:activity') {
            set({ activity: msg.payload });
            if (activityTimer) window.clearTimeout(activityTimer);
            activityTimer = window.setTimeout(() => set({ activity: null }), 4000);
          }
        } catch {
          // ignore malformed messages
        }
      };
    };

    openSocket();

    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  },

  setActivePageId: (activePageId) =>
    set({
      activePageId,
      selectedId: null,
      selectedIds: [],
      selectedElement: null,
      frameMode: 'frame',
      activeCommentId: null,
    }),

  createPage: async (name) => {
    const page = await api.createPage(name);
    set((s) => ({
      pages: s.pages.some((p) => p.id === page.id) ? s.pages : [...s.pages, page],
      activePageId: page.id,
      selectedId: null,
      selectedElement: null,
    }));
  },

  deletePage: async (id) => {
    await api.deletePage(id);
  },

  setTool: (tool) => set({ tool, frameMode: 'frame', selectedElement: null }),
  selectFrame: (selectedId) =>
    set((state) => ({
      selectedId,
      selectedIds: selectedId ? [selectedId] : [],
      frameMode: state.selectedId === selectedId ? state.frameMode : 'frame',
      selectedElement: state.selectedId === selectedId ? state.selectedElement : null,
      rightOpen: selectedId ? true : state.rightOpen,
    })),
  setSelectedIds: (ids) =>
    set({
      selectedIds: ids,
      selectedId: ids[0] ?? null,
      frameMode: 'frame',
      selectedElement: null,
    }),
  toggleSelectFrame: (id) =>
    set((state) => {
      const exists = state.selectedIds.includes(id);
      const next = exists ? state.selectedIds.filter((x) => x !== id) : [...state.selectedIds, id];
      return {
        selectedIds: next,
        selectedId: next[0] ?? null,
        frameMode: 'frame',
        selectedElement: null,
      };
    }),
  setFrameMode: (frameMode) =>
    set((state) => ({
      frameMode,
      selectedElement: frameMode === 'inspect' ? state.selectedElement : null,
    })),
  setSelectedElement: (selectedElement) =>
    set((s) => ({ selectedElement, selectedMids: selectedElement ? s.selectedMids : [] })),
  setSelectedMids: (selectedMids) => set({ selectedMids }),
  setContextMenu: (contextMenu) => set({ contextMenu }),
  setFrameTree: (frameId, nodes) => set((state) => ({ frameTrees: { ...state.frameTrees, [frameId]: nodes } })),
  setActiveCommentId: (activeCommentId) => set({ activeCommentId }),
  triggerReveal: (id) =>
    set((state) => {
      const frame = state.frames.find((f) => f.id === id);
      if (!frame) return state;
      return {
        revealByFrame: { ...state.revealByFrame, [id]: { nonce: Date.now(), html: frame.html } },
      };
    }),

  setViewport: (next, smooth = false) => {
    if (smoothTimer) window.clearTimeout(smoothTimer);
    set((state) => ({
      viewport: typeof next === 'function' ? next(state.viewport) : next,
      smoothViewport: smooth,
    }));
    if (smooth) {
      smoothTimer = window.setTimeout(() => set({ smoothViewport: false }), 320);
    }
  },

  fitToScreen: (containerWidth, containerHeight) => {
    const { frames, activePageId } = get();
    const pageFrames = frames.filter((f) => f.pageId === activePageId);
    if (pageFrames.length === 0) {
      get().setViewport({ x: 160, y: 110, zoom: 1 }, true);
      return;
    }
    const minX = Math.min(...pageFrames.map((f) => f.x));
    const minY = Math.min(...pageFrames.map((f) => f.y));
    const maxX = Math.max(...pageFrames.map((f) => f.x + f.width));
    const maxY = Math.max(...pageFrames.map((f) => f.y + f.height));
    const padX = 320;
    const padY = 120;
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const availW = Math.max(240, containerWidth - padX);
    const availH = Math.max(240, containerHeight - padY * 2);
    const zoom = Math.min(1.15, Math.max(0.15, Math.min(availW / contentW, availH / contentH)));
    const x = (containerWidth - contentW * zoom) / 2 - minX * zoom;
    const y = (containerHeight - contentH * zoom) / 2 - minY * zoom;
    get().setViewport({ x, y, zoom }, true);
  },

  setGuides: (guides) => set({ guides }),
  toggleLeft: () => set((s) => ({ leftOpen: !s.leftOpen })),
  toggleRight: () => set((s) => ({ rightOpen: !s.rightOpen })),
  toggleDarkMode: () =>
    set((s) => {
      const next = !s.darkMode;
      localStorage.setItem('mache:dark', next ? '1' : '0');
      return { darkMode: next };
    }),
  setLogoId: (logoId) => {
    localStorage.setItem('mache:logo', logoId);
    set({ logoId });
  },
  setTasteModalOpen: (tasteModalOpen) => set({ tasteModalOpen }),
  setLogoModalOpen: (logoModalOpen) => set({ logoModalOpen }),

  pushHistory: () => {
    set((state) => ({
      past: [...state.past.slice(-(MAX_HISTORY - 1)), snapshotFrames(state.frames)],
      future: [],
    }));
  },

  undo: async () => {
    const { past, frames } = get();
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    const currentSnap = snapshotFrames(frames);

    set((state) => ({
      past: state.past.slice(0, -1),
      future: [currentSnap, ...state.future].slice(0, MAX_HISTORY),
      historyVersion: state.historyVersion + 1,
      frames: snapshotFrames(previous).sort((a, b) => a.zIndex - b.zIndex),
      selectedIds: state.selectedIds.filter((id) => previous.some((f) => f.id === id)),
      selectedId: previous.some((f) => f.id === state.selectedId) ? state.selectedId : null,
      selectedElement: null,
      livePatches: {},
    }));

    await syncFramesToServer(frames, previous);
  },

  redo: async () => {
    const { future, frames } = get();
    if (future.length === 0) return;
    const next = future[0];
    const currentSnap = snapshotFrames(frames);

    set((state) => ({
      future: state.future.slice(1),
      past: [...state.past, currentSnap].slice(-MAX_HISTORY),
      historyVersion: state.historyVersion + 1,
      frames: snapshotFrames(next).sort((a, b) => a.zIndex - b.zIndex),
      selectedIds: state.selectedIds.filter((id) => next.some((f) => f.id === id)),
      selectedId: next.some((f) => f.id === state.selectedId) ? state.selectedId : null,
      selectedElement: null,
      livePatches: {},
    }));

    await syncFramesToServer(frames, next);
  },

  renameCanvas: async (name) => {
    set({ name });
    await api.renameCanvas(name);
  },

  updateTokensLocal: (tokens) => set({ tokens }),
  saveTokens: async (tokens) => {
    set({ tokens });
    await api.updateTokens(tokens);
  },

  updateDesignMdLocal: (designMd) => set({ designMd }),
  saveDesignMd: async (designMd) => {
    set({ designMd });
    await api.updateDesignMd(designMd);
  },

  createFrame: async (input = {}) => {
    get().pushHistory();
    const frame = await api.createFrame({ pageId: get().activePageId, ...input });
    set((state) => {
      const exists = state.frames.some((f) => f.id === frame.id);
      return {
        frames: exists ? state.frames : [...state.frames, frame],
        selectedId: frame.id,
        selectedIds: [frame.id],
        rightOpen: true,
        tool: 'select',
      };
    });
    return frame;
  },

  duplicateFrame: async (id) => {
    get().pushHistory();
    const frame = await api.duplicateFrame(id);
    set((state) => ({
      frames: state.frames.some((f) => f.id === frame.id) ? state.frames : [...state.frames, frame],
      selectedId: frame.id,
    }));
  },

  updateFrameLocal: (id, patch) => {
    set((state) => ({
      frames: state.frames.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  },

  commitFrame: async (id, patch) => {
    get().updateFrameLocal(id, patch);
    await api.updateFrame(id, patch);
  },

  deleteFrame: async (id) => {
    get().pushHistory();
    set((state) => {
      const nextIds = state.selectedIds.filter((x) => x !== id);
      return {
        frames: state.frames.filter((f) => f.id !== id),
        selectedIds: nextIds,
        selectedId: nextIds[0] ?? null,
        selectedElement: state.selectedElement?.frameId === id ? null : state.selectedElement,
      };
    });
    await api.deleteFrame(id);
  },

  addComment: async (input) => {
    const pin = await api.addComment({ pageId: get().activePageId, ...input });
    set((s) => ({
      comments: s.comments.some((c) => c.id === pin.id) ? s.comments : [...s.comments, pin],
      activeCommentId: pin.id,
      tool: 'select',
    }));
    return pin;
  },

  queueComment: async (id) => {
    await api.updateComment(id, { status: 'queued', resolved: false });
  },

  runComment: async (id) => {
    await api.runComment(id);
  },

  toggleResolveComment: async (id) => {
    const curr = get().comments.find((c) => c.id === id);
    if (!curr) return;
    await api.updateComment(id, { resolved: !curr.resolved });
  },

  deleteComment: async (id) => {
    await api.deleteComment(id);
  },
}));
