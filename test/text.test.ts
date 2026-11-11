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
