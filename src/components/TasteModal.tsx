import { Globe, ImagePlus, Loader2, Sparkles, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useRef, useState } from 'react';
import { api } from '../lib/api';
import { sampleImagePalette } from '../lib/imagePalette';
import { useCanvasStore } from '../store/canvasStore';

export function TasteModal() {
  const { tasteModalOpen, setTasteModalOpen, setActivePageId, darkMode } = useCanvasStore();
  const [tab, setTab] = useState<'url' | 'image'>('url');
  const [url, setUrl] = useState('');
  const [applyTokens, setApplyTokens] = useState(true);
  const [deepAi, setDeepAi] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewColors, setPreviewColors] = useState<{ hex: string; share: number }[]>([]);
  const [imageName, setImageName] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const close = () => {
    if (busy) return;
    setError(null);
    setTasteModalOpen(false);
  };

  const handleUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const digest = await api.extractTasteUrl(url.trim(), applyTokens, deepAi);
      if (digest.pageId) setActivePageId(digest.pageId);
      setUrl('');
      setTasteModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to extract taste.');
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (file: File | null) => {
    if (!file) return;
    setError(null);
    setImageName(file.name);
    const palette = await sampleImagePalette(file, 7);
    setPreviewColors(palette);
  };

  const handleImageSubmit = async () => {
    if (previewColors.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const digest = await api.extractTasteImage(imageName || 'Reference', previewColors, applyTokens);
      if (digest.pageId) setActivePageId(digest.pageId);
      setPreviewColors([]);
      setImageName('');
      setTasteModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to extract image taste.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {tasteModalOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={close}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-lg rounded-2xl border p-6 shadow-2xl ${
              darkMode
                ? 'border-white/10 bg-[#171716] text-neutral-100'
                : 'border-black/10 bg-white text-neutral-900'
            }`}
          >
            <div className="mb-4 flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#d94e28]/12 text-[#d94e28]">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold tracking-tight">Extract Taste</h2>
                  <p className={`text-xs ${darkMode ? 'text-neutral-400' : 'text-neutral-500'}`}>
                    Turn any URL or image into live Palette, Fonts, Type Scale &amp; Rules frames.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={close}
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                  darkMode ? 'text-neutral-400 hover:bg-white/10' : 'text-neutral-500 hover:bg-black/5'
                }`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Source tabs */}
            <div
              className={`mb-4 grid grid-cols-2 gap-1 rounded-xl p-1 ${
                darkMode ? 'bg-white/6' : 'bg-black/5'
              }`}
            >
              {(['url', 'image'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setTab(t);
                    setError(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                    tab === t
                      ? darkMode
                        ? 'bg-neutral-100 text-neutral-900 shadow-xs'
                        : 'bg-white text-neutral-900 shadow-xs'
                      : darkMode
                        ? 'text-neutral-400 hover:text-neutral-100'
                        : 'text-neutral-500 hover:text-neutral-900'
                  }`}
                >
                  {t === 'url' ? <Globe className="h-3.5 w-3.5" /> : <ImagePlus className="h-3.5 w-3.5" />}
                  {t === 'url' ? 'Website URL' : 'Image / Screenshot'}
                </button>
              ))}
            </div>

            {tab === 'url' ? (
              <form onSubmit={handleUrlSubmit} className="space-y-4">
                <div>
                  <label className={`mb-1.5 block text-xs font-medium ${darkMode ? 'text-neutral-300' : 'text-neutral-700'}`}>
                    Reference URL
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="https://linear.app or stripe.com"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    disabled={busy}
                    className={`w-full rounded-xl border px-3 py-2.5 text-xs outline-none transition ${
                      darkMode
                        ? 'border-white/10 bg-black/30 text-white placeholder:text-neutral-500 focus:border-[#d94e28]'
                        : 'border-black/10 bg-neutral-50 text-neutral-900 placeholder:text-neutral-400 focus:border-[#d94e28] focus:bg-white'
                    }`}
                  />
                  <p className={`mt-1.5 text-[11px] ${darkMode ? 'text-neutral-500' : 'text-neutral-400'}`}>
                    Measured locally with headless Chrome — no external API keys required.
                  </p>
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={applyTokens}
                    onChange={(e) => setApplyTokens(e.target.checked)}
                    className="accent-[#d94e28]"
                  />
                  <span className={darkMode ? 'text-neutral-300' : 'text-neutral-600'}>
                    Append <code className="font-mono text-[11px]">--taste-*</code> tokens to <code className="font-mono text-[11px]">tokens.css</code> &amp; update <code className="font-mono text-[11px]">DESIGN.md</code>
                  </span>
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={deepAi}
                    onChange={(e) => setDeepAi(e.target.checked)}
                    className="accent-[#d94e28]"
                  />
                  <span className={darkMode ? 'text-neutral-300' : 'text-neutral-600'}>
                    Draft <strong>Signature</strong> &amp; <strong>Application</strong> frames with AI (streams in live)
                  </span>
                </label>

                {error && (
                  <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-500">
                    {error}
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={close}
                    disabled={busy}
                    className={`rounded-xl px-3.5 py-2 text-xs font-medium transition ${
                      darkMode ? 'text-neutral-300 hover:bg-white/10' : 'text-neutral-600 hover:bg-black/5'
                    }`}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy || !url.trim()}
                    className="flex items-center gap-2 rounded-xl bg-[#d94e28] px-4 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-[#c24220] disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    {busy ? 'Measuring site…' : 'Extract taste'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
                  className="hidden"
                />
                <div
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleFile(e.dataTransfer.files?.[0] ?? null);
                  }}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-4 py-8 text-center transition ${
                    darkMode
                      ? 'border-white/15 bg-white/3 hover:border-[#d94e28]/60'
                      : 'border-black/15 bg-neutral-50 hover:border-[#d94e28]/60'
                  }`}
                >
                  <ImagePlus className={`mb-2 h-6 w-6 ${darkMode ? 'text-neutral-400' : 'text-neutral-400'}`} />
                  <p className="text-xs font-medium">
                    {imageName ? imageName : 'Drop an image or click to browse'}
                  </p>
                  <p className={`mt-1 text-[11px] ${darkMode ? 'text-neutral-500' : 'text-neutral-400'}`}>
                    PNG, JPG, WebP — dominant colors sampled locally in milliseconds
                  </p>
                </div>

                {previewColors.length > 0 && (
                  <div>
                    <div className="mb-2 flex h-10 overflow-hidden rounded-xl border border-black/10">
                      {previewColors.map((c) => (
                        <div
                          key={c.hex}
                          style={{ flex: c.share, background: c.hex }}
                          title={`${c.hex} (${c.share}%)`}
                        />
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {previewColors.map((c) => (
                        <span
                          key={c.hex}
                          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10px] ${
                            darkMode ? 'bg-white/8 text-neutral-300' : 'bg-black/5 text-neutral-600'
                          }`}
                        >
                          <span className="h-2.5 w-2.5 rounded-xs border border-black/10" style={{ background: c.hex }} />
                          {c.hex}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={applyTokens}
                    onChange={(e) => setApplyTokens(e.target.checked)}
                    className="accent-[#d94e28]"
                  />
                  <span className={darkMode ? 'text-neutral-300' : 'text-neutral-600'}>
                    Append <code className="font-mono text-[11px]">--taste-*</code> tokens &amp; update <code className="font-mono text-[11px]">DESIGN.md</code>
                  </span>
                </label>

                {error && (
                  <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-500">
                    {error}
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={close}
                    disabled={busy}
                    className={`rounded-xl px-3.5 py-2 text-xs font-medium transition ${
                      darkMode ? 'text-neutral-300 hover:bg-white/10' : 'text-neutral-600 hover:bg-black/5'
                    }`}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleImageSubmit}
                    disabled={busy || previewColors.length === 0}
                    className="flex items-center gap-2 rounded-xl bg-[#d94e28] px-4 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-[#c24220] disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    {busy ? 'Generating frames…' : 'Create taste canvas'}
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
