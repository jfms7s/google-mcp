import { convert } from 'html-to-text';

/** Readable text from an HTML mail body: no images, links kept as "text [url]". */
export function htmlToPlain(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { ignoreHref: false, hideLinkHrefIfSameAsText: true } },
    ],
  }).trim();
}

const ATTRIBUTION_LINE = /^On .+ wrote:\s*$/;

/** Drops everything from the first "On … wrote:" line or ">"-quoted line onward. */
export function trimQuoted(text: string): string {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    // Mail clients often wrap the attribution over two lines.
    const wrapped = /^On /.test(line) && /wrote:\s*$/.test(lines[i + 1] ?? '');
    if (ATTRIBUTION_LINE.test(line) || wrapped || line.startsWith('>')) {
      return lines.slice(0, i).join('\n').trimEnd();
    }
  }
  return text;
}

export type Clipped = { text: string; truncated: boolean; nextOffset?: number };

/** A window of `max` characters from `offset`, with a note saying how to continue. */
export function clip(
  text: string,
  offset: number,
  max: number,
  continuation?: (nextOffset: number) => string,
): Clipped {
  const end = offset + max;
  if (end >= text.length) return { text: text.slice(offset), truncated: false };
  const remaining = text.length - end;
  return {
    text: `${text.slice(offset, end)}\n…[truncated, ${remaining} more characters; ${continuation ? continuation(end) : `call again with offset=${end}`}]`,
    truncated: true,
    nextOffset: end,
  };
}
