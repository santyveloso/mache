export async function sampleImagePalette(
  file: File,
  maxColors = 7,
): Promise<{ hex: string; share: number }[]> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 160 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  const { data } = ctx.getImageData(0, 0, w, h);
  const buckets = new Map<string, { r: number; g: number; b: number; count: number }>();

  // Quantize into 24-step RGB buckets for crisp dominant clustering
  const step = 24;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const key = `${Math.round(r / step)}-${Math.round(g / step)}-${Math.round(b / step)}`;
    const prev = buckets.get(key);
    if (prev) {
      prev.r += r;
      prev.g += g;
      prev.b += b;
      prev.count += 1;
    } else {
      buckets.set(key, { r, g, b, count: 1 });
    }
  }

  const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
  const picked: { r: number; g: number; b: number; count: number }[] = [];

  for (const item of sorted) {
    const avg = { r: item.r / item.count, g: item.g / item.count, b: item.b / item.count };
    const tooClose = picked.some((p) => {
      const dr = p.r - avg.r;
      const dg = p.g - avg.g;
      const db = p.b - avg.b;
      return Math.sqrt(dr * dr + dg * dg + db * db) < 38;
    });
    if (!tooClose) {
      picked.push({ ...avg, count: item.count });
      if (picked.length >= maxColors) break;
    }
  }

  const total = picked.reduce((s, p) => s + p.count, 0) || 1;
  return picked.map((p) => ({
    hex: `#${[p.r, p.g, p.b]
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'))
      .join('')}`,
    share: Math.max(1, Math.round((p.count / total) * 100)),
  }));
}
