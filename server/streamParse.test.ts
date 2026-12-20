import { describe, expect, it } from 'vitest';
import { looksLikeNewFrames, parseStreamingEdits, parseStreamingFrames } from './streamParse.js';

const full = JSON.stringify({
  placement: 'right',
  frames: [
    { name: 'Pricing', background: '#fff', width: 640, height: 700, html: '<style>.a{color:"red"}</style><div class="a">Plans\n"Pro"</div>' },
    { name: 'FAQ', background: '#f5f5f5', html: '<div>Q&amp;A {"name":"trap"}</div>' },
  ],
  reply: 'ok',
});

describe('parseStreamingFrames', () => {
  it('reads complete frames', () => {
    const frames = parseStreamingFrames(full);
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({ name: 'Pricing', background: '#fff', width: 640, height: 700, htmlDone: true });
    expect(frames[0].html).toBe('<style>.a{color:"red"}</style><div class="a">Plans\n"Pro"</div>');
    expect(frames[1]).toMatchObject({ name: 'FAQ', htmlDone: true });
    expect(frames[1].html).toContain('{"name":"trap"}');
  });

  it('is monotonic and never throws at any cut point', () => {
    let lastLen = 0;
    for (let cut = 0; cut <= full.length; cut++) {
      const frames = parseStreamingFrames(full.slice(0, cut));
      const total = frames.reduce((n, f) => n + f.html.length, 0);
      expect(total).toBeGreaterThanOrEqual(lastLen);
      lastLen = total;
      // The html is always a prefix of the final html.
      const final = parseStreamingFrames(full);
      frames.forEach((f, i) => expect(final[i].html.startsWith(f.html)).toBe(true));
    }
  });

  it('exposes partial html mid-stream with htmlDone false', () => {
    const cut = full.indexOf('Plans') + 3;
    const [first] = parseStreamingFrames(full.slice(0, cut));
    expect(first.name).toBe('Pricing');
    expect(first.htmlDone).toBe(false);
    expect(first.html.endsWith('Pla')).toBe(true);
  });

  it('ignores edit responses', () => {
    const edit = '{"edits":[{"find":"a","replace":"b"}],"reply":"x"}';
    expect(parseStreamingFrames(edit)).toEqual([]);
    expect(looksLikeNewFrames(edit)).toBe(false);
    expect(looksLikeNewFrames(full.slice(0, 40))).toBe(true);
  });
});

describe('parseStreamingEdits', () => {
  const editFull = JSON.stringify({
    edits: [
      { find: '<button class="cta">Go</button>', replace: '<button class="cta sel-glow">Go now</button>' },
      { find: '</style>', replace: '.sel-glow{box-shadow:0 0 12px "red";\ncontent:"}"}\n</style>' },
    ],
    reply: 'Made the button glow.',
  });

  it('emits each edit only after its enclosing brace closes and stays monotonic at every cut', () => {
    let lastCount = 0;
    const firstClose = editFull.indexOf('},{') + 1;
    for (let cut = 0; cut <= editFull.length; cut++) {
      const edits = parseStreamingEdits(editFull.slice(0, cut));
      expect(edits.length).toBeGreaterThanOrEqual(lastCount);
      lastCount = edits.length;
      if (cut < firstClose) expect(edits).toHaveLength(0);
    }
    const finalEdits = parseStreamingEdits(editFull);
    expect(finalEdits).toHaveLength(2);
    expect(finalEdits[0]).toEqual({
      find: '<button class="cta">Go</button>',
      replace: '<button class="cta sel-glow">Go now</button>',
    });
    expect(finalEdits[1]).toEqual({
      find: '</style>',
      replace: '.sel-glow{box-shadow:0 0 12px "red";\ncontent:"}"}\n</style>',
    });
  });

  it('emits the first edit while the second edit and reply are still streaming', () => {
    const mid = editFull.indexOf('.sel-glow');
    const edits = parseStreamingEdits(editFull.slice(0, mid));
    expect(edits).toHaveLength(1);
    expect(edits[0].replace).toContain('sel-glow');
  });

  it('handles replace-before-find, empty replacement, fenced JSON, and reply-before-edits', () => {
    const fenced = '```json\n{"reply":"done","edits":[{"replace":"","find":"<span>old</span>"}]}\n```';
    expect(parseStreamingEdits(fenced)).toEqual([{ find: '<span>old</span>', replace: '' }]);
  });

  it('ignores "edits":[ appearing inside a top-level html string or frames response', () => {
    const trap = JSON.stringify({ html: '<p>"edits":[{"find":"a","replace":"b"}]</p>', reply: 'ok' });
    expect(parseStreamingEdits(trap)).toEqual([]);
    expect(parseStreamingEdits(full)).toEqual([]);
  });
});
