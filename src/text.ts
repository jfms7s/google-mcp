import { convert } from 'html-to-text';
import { Parser } from 'htmlparser2';

// Real mail stays far below both. 500 is also where browsers stop nesting.
const MAX_DEPTH = 500;
// Each output line of a nested quote or list is indented by its depth, so depth
// times lines bounds how large the text can grow.
const MAX_DEPTH_WEIGHT = 10_000_000;

/**
 * Whether converting would overflow the stack, block the event loop or run out of
 * memory. Stops reading at the first excess, so the check itself stays cheap.
 */
function nestsTooDeeply(html: string): boolean {
  let depth = 0;
  let weight = 0;
  let excess = false;
  const add = (lines: number): void => {
    weight += depth * lines;
    if (depth > MAX_DEPTH || weight > MAX_DEPTH_WEIGHT) {
      excess = true;
      parser.pause();
    }
  };
  const parser = new Parser({
    onopentagname: () => {
      depth += 1;
      add(1);
    },
    ontext: (text) => add(text.split('\n').length),
    onclosetag: () => {
      depth -= 1;
    },
  });
  parser.write(html);
  return excess;
}

/** Readable text from an HTML mail body: no images, links kept as "text [url]". */
export function htmlToPlain(html: string): string {
  if (nestsTooDeeply(html)) return '[HTML body not shown: elements are nested too deeply]';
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
