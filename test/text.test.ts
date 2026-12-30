import { describe, expect, it } from 'vitest';
import { clip, htmlToPlain, trimQuoted } from '../src/text.js';

describe('htmlToPlain', () => {
  it('converts markup to text without wrapping and drops images', () => {
    const out = htmlToPlain(
      '<p>Hello <b>there</b></p><img src="x.png"><p>See <a href="https://e.com/a">this</a></p>',
    );
    expect(out).toContain('Hello there');
    expect(out).toContain('this [https://e.com/a]');
    expect(out).not.toContain('x.png');
  });
});

describe('htmlToPlain on deeply nested HTML', () => {
  const nest = (open: string, close: string, n: number) =>
    `${open.repeat(n)}deep${close.repeat(n)}`;
  const shapes: Record<string, string> = {
    divs: nest('<div>', '</div>', 100_000),
    'unclosed divs': '<div>'.repeat(100_000),
    'stray closing tags': '<div>'.repeat(100_000) + '</p>'.repeat(100_000),
    lists: nest('<ul><li>', '</li></ul>', 30_000),
    tables: nest('<table><tr><td>', '</td></tr></table>', 30_000),
    svg: `<svg>${nest('<g>', '</g>', 100_000)}`,
  };

  it.each(Object.entries(shapes))(
    'gives up on %s within the time limit',
    (_name, html) => {
      const started = performance.now();
      expect(htmlToPlain(html)).toBe('[HTML body not shown: elements are nested too deeply]');
      expect(performance.now() - started).toBeLessThan(2000);
    },
    10_000,
  );

  it('gives up on many lines inside deep quoting, whose output would be huge', () => {
    const html = '<blockquote>'.repeat(400) + 'x<br>'.repeat(100_000);
    expect(htmlToPlain(html)).toBe('[HTML body not shown: elements are nested too deeply]');
  });

  it('still converts nesting up to the limit', () => {
    expect(htmlToPlain(nest('<div>', '</div>', 200))).toBe('deep');
    expect(htmlToPlain(nest('<ul><li>', '</li></ul>', 100))).toContain('deep');
  });

  it('counts depth, not the number of elements', () => {
    expect(htmlToPlain('<br></br></p><div>x</div>'.repeat(1000))).toContain('x');
  });
});

describe('trimQuoted', () => {
  it('drops the "On … wrote:" tail', () => {
    const text = 'Thanks!\n\nOn Mon, 3 Nov 2026 at 10:00, Ann <a@x.com> wrote:\n> old\n> older';
    expect(trimQuoted(text)).toBe('Thanks!');
  });
  it('drops from the first quoted line', () => {
    expect(trimQuoted('Reply\n> quoted\nmore')).toBe('Reply');
  });
  it('handles an attribution wrapped over two lines', () => {
    expect(trimQuoted('Hi\nOn Mon, 3 Nov 2026 at 10:00, Ann Someone\n<a@x.com> wrote:\nold')).toBe(
      'Hi',
    );
  });
  it('leaves text without quotes alone', () => {
    expect(trimQuoted('On the other hand\nfine')).toBe('On the other hand\nfine');
  });
});

describe('clip', () => {
  it('returns the whole text when it fits', () => {
    expect(clip('abcdef', 0, 10)).toEqual({ text: 'abcdef', truncated: false });
  });
  it('cuts with the exact note and next offset', () => {
    expect(clip('abcdefghij', 2, 4)).toEqual({
      text: 'cdef\n…[truncated, 4 more characters; call again with offset=6]',
      truncated: true,
      nextOffset: 6,
    });
  });
  it('is not truncated when the window ends exactly at the end', () => {
    expect(clip('abcd', 0, 4).truncated).toBe(false);
  });
});
