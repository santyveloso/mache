export type ShaderKind = 'mesh' | 'grain' | 'dithering' | 'warp' | 'paper' | 'waves';

export interface ShaderConfig {
  kind: ShaderKind;
  colors: string[];
  colorBack?: string;
  speed: number;
  scale: number;
  opacity: number;
}

export interface PageMeta {
  id: string;
  name: string;
  background?: string;
}

export interface FrameMeta {
  id: string;
  pageId: string;
  name: string;
  caption?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  background?: string;
  shader?: ShaderConfig | null;
}

export interface Frame extends FrameMeta {
  html: string;
}

export type CommentStatus = 'open' | 'queued' | 'running' | 'resolved' | 'error';

export interface CommentPin {
  id: string;
  pageId: string;
  frameId?: string;
  x: number;
  y: number;
  relX?: number;
  relY?: number;
  selector?: string;
  elementTag?: string;
  /** Verbatim outerHTML of the selected element, so the AI edits exactly that element. */
  elementHtml?: string;
  text: string;
  author: string;
  status: CommentStatus;
  resolved: boolean;
  reply?: string;
  durationMs?: number;
  error?: string;
  createdAt: number;
}

export interface TasteColor {
  hex: string;
  role: 'ground' | 'surface' | 'ink' | 'ink-soft' | 'accent' | 'line' | 'other';
  share: number;
  usage: string;
}

export interface TasteFont {
  family: string;
  weights: number[];
  role: string;
}

export interface TasteTypeStep {
  role: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  fontWeight: number;
  letterSpacing: string;
  textTransform?: string;
  sample: string;
}

/** A text block on the site's first screen (1440x900), used to recreate its composition. */
export interface TasteHeroBlock {
  text: string;
  fontFamily: string;
  fontSize: number;
  textTransform: string;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TasteElement {
  kind: 'button' | 'pill' | 'link';
  label: string;
  background: string;
  color: string;
  border: string;
  borderRadius: string;
  padding: string;
  fontSize: string;
  fontWeight: string;
}

export interface TasteDigest {
  id: string;
  source: string;
  kind: 'url' | 'image';
  title: string;
  slug: string;
  extractedAt: number;
  heroImage?: string;
  colors: TasteColor[];
  gradients: string[];
  cssVars?: Record<string, string>;
  fontLinks?: string[];
  /** @font-face rules for self-hosted fonts, copied into workspace assets at extraction. */
  fontFaceCss?: string;
  /** Full-width section colors top to bottom, as % of page height. */
  bands?: { hex: string; from: number; to: number }[];
  hero?: TasteHeroBlock[];
  fonts: TasteFont[];
  typeScale: TasteTypeStep[];
  elements: TasteElement[];
  radii: string[];
  shadows: string[];
  borders: string[];
  transitions: string[];
  feels: string;
  rules: string[];
  avoid: string[];
  pageId?: string;
}

export interface CanvasMeta {
  version: 2;
  name: string;
  pages: PageMeta[];
  frames: FrameMeta[];
  comments: CommentPin[];
}

export interface CanvasStatePayload {
  name: string;
  workspaceDir: string;
  tokens: string;
  designMd: string;
  pages: PageMeta[];
  frames: Frame[];
  comments: CommentPin[];
  taste: TasteDigest | null;
}

export type ToolMode = 'select' | 'hand' | 'frame' | 'comment';
export type FrameInteractionMode = 'frame' | 'inspect' | 'play';

export interface GuideLine {
  orientation: 'vertical' | 'horizontal';
  position: number;
}

/** One element in a frame's layer tree (Bridge v2). `mid` is an in-memory id, never saved to disk. */
export interface LayerNode {
  mid: string;
  tag: string;
  name: string;
  hidden: boolean;
  children: LayerNode[];
}

/** Commands the parent can run inside a frame iframe (Bridge v2). Indexes count layer children only. */
export type BridgeCommand =
  | { op: 'tree' }
  | { op: 'select'; mid: string | null }
  | { op: 'hover'; mid: string | null }
  | { op: 'serialize' }
  | { op: 'find'; selector: string }
  | { op: 'set-style'; mid: string; styles: Record<string, string | null> }
  | { op: 'set-attr'; mid: string; name: string; value: string | null }
  | { op: 'set-text'; mid: string; text: string }
  | { op: 'insert'; parentMid: string | null; index: number; html: string }
  | { op: 'move'; mid: string; parentMid: string | null; index: number }
  | { op: 'remove'; mid: string }
  | { op: 'duplicate'; mid: string }
  | { op: 'wrap'; mid: string; tag?: string; styles?: Record<string, string> }
  | { op: 'set-hidden'; mid: string; hidden: boolean }
  | { op: 'rename'; mid: string; name: string }
  | { op: 'nav'; mid: string; to: 'child' | 'parent' | 'next' | 'prev' }
  | { op: 'outer-html'; mid: string; portable?: boolean }
  | { op: 'measure'; mid: string }
  | { op: 'get-style'; mid: string }
  | { op: 'paste-style'; mid: string; styles: Record<string, string> }
  | { op: 'group'; mids: string[] }
  | { op: 'ungroup'; mid: string }
  | { op: 'reorder'; mid: string; to: 'front' | 'forward' | 'backward' | 'back' }
  | { op: 'insert-after'; mid: string | null; html: string }
  | { op: 'select-many'; mids: string[] };

export interface SelectedElement {
  frameId: string;
  mid?: string;
  selector: string;
  /** Clean outerHTML as saved on disk; omitted when very large. */
  html?: string;
  /** Flow link: id of the frame this element navigates to (data-link). */
  link?: string;
  tag: string;
  text: string | null;
  isLeafText: boolean;
  styles: {
    color: string;
    backgroundColor: string;
    fontSize: string;
    fontWeight: string;
    lineHeight: string;
    letterSpacing: string;
    padding: string;
    borderRadius: string;
    opacity: string;
  };
}

/** A frame being generated, drawn live on the canvas before it exists on disk. */
export interface StreamFramePayload {
  key: string;
  /** Set when the stream fills an existing placeholder frame instead of a new ghost. */
  frameId?: string;
  pageId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  name: string;
  background: string;
  html: string;
}

/** One AI change waiting for Accept / Revert. */
export interface AiReview {
  id: string;
  /** 'variants': several new frames, pick one to replace the source. Default: an edit / new frames. */
  kind?: 'edit' | 'variants';
  /** The frame the AI was asked about (and edited, when beforeHtml is set). */
  frameId: string;
  pageId: string;
  note: string;
  /** HTML before the edit; absent when the AI only created frames. */
  beforeHtml?: string;
  createdFrameIds: string[];
  createdAt: number;
}

export type WsServerEvent =
  | { type: 'reviews:sync'; payload: { reviews: AiReview[] } }
  | { type: 'canvas:sync'; payload: CanvasStatePayload }
  | { type: 'frame:upsert'; payload: Frame; source?: 'agent' | 'user' }
  | { type: 'frame:delete'; payload: { id: string } }
  | {
      type: 'frame:agent-active';
      payload: { id: string | null; label?: string; phase?: 'thinking' | 'writing'; chars?: number };
    }
  | { type: 'frame:stream'; payload: StreamFramePayload }
  | { type: 'frame:stream-end'; payload: { keys: string[] } }
  | { type: 'frame:live-patch'; payload: { id: string; html: string | null } }
  | { type: 'page:sync'; payload: { pages: PageMeta[] } }
  | { type: 'comment:upsert'; payload: CommentPin }
  | { type: 'comment:delete'; payload: { id: string } }
  | { type: 'tokens:update'; payload: { tokens: string } }
  | { type: 'designmd:update'; payload: { designMd: string } }
  | { type: 'taste:update'; payload: { taste: TasteDigest } }
  | { type: 'agent:activity'; payload: { tool: string; summary: string; timestamp: number } };
