// Reads back what a Gmail media upload carried: the JSON metadata part and the
// RFC 822 message, with RFC 2047 headers and the text part decoded.

export type ParsedMail = { headers: Record<string, string>; text: string };

/** Splits a multipart body on its boundary, dropping the preamble and epilogue. */
function splitMultipart(body: string, boundary: string): string[] {
  return body
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((p) => p.replace(/^\r?\n/, '').replace(/\r?\n$/, ''));
}

function splitHead(raw: string): { head: string; body: string } {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) return { head: raw, body: '' };
  return { head: raw.slice(0, match.index), body: raw.slice(match.index + match[0].length) };
}

/** Decodes the bytes of one RFC 2047 encoded word. */
function wordBytes(encoding: string, text: string): Buffer {
  if (encoding.toUpperCase() === 'B') return Buffer.from(text, 'base64');
  const bytes = text
    .replace(/_/g, ' ')
    .replace(/=([0-9A-F]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1');
}

/** Decodes RFC 2047 encoded words; whitespace between adjacent words is dropped. */
export function decodeWords(value: string): string {
  const word = /=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi;
  const joined = value.replace(/(\?=)\s+(=\?)/g, '$1$2');
  let out = '';
  let last = 0;
  let pending: Buffer[] = [];
  const flush = () => {
    out += Buffer.concat(pending).toString('utf8');
    pending = [];
  };
  for (const m of joined.matchAll(word)) {
    if (m.index > last) {
      flush();
      out += joined.slice(last, m.index);
    }
    pending.push(wordBytes(m[2]!, m[3]!));
    last = m.index + m[0].length;
  }
  flush();
  return out + joined.slice(last);
}

function parseHeaders(head: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers[line.slice(0, colon).trim().toLowerCase()] = decodeWords(line.slice(colon + 1).trim());
  }
  return headers;
}

function decodeBody(body: string, encoding: string | undefined): string {
  switch ((encoding ?? '').toLowerCase()) {
    case 'base64':
      return Buffer.from(body.replace(/\s+/g, ''), 'base64')
        .toString('utf8')
        .replace(/\r\n/g, '\n');
    case 'quoted-printable': {
      const soft = body.replace(/=\r?\n/g, '');
      const bytes = soft.replace(/=([0-9A-F]{2})/gi, (_m, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
      return Buffer.from(bytes, 'latin1').toString('utf8').replace(/\r\n/g, '\n');
    }
    default:
      return Buffer.from(body, 'latin1').toString('utf8').replace(/\r\n/g, '\n');
  }
}

function boundaryOf(contentType: string | undefined): string | undefined {
  return /boundary="?([^";]+)"?/i.exec(contentType ?? '')?.[1];
}

/** The first text/plain part that isn't an attachment, decoded. */
function textOf(headers: Record<string, string>, body: string): string {
  const type = headers['content-type'] ?? 'text/plain';
  const boundary = boundaryOf(type);
  if (/^multipart\//i.test(type) && boundary) {
    for (const part of splitMultipart(body, boundary)) {
      const { head, body: partBody } = splitHead(part);
      const partHeaders = parseHeaders(head);
      if (/attachment/i.test(partHeaders['content-disposition'] ?? '')) continue;
      const text = textOf(partHeaders, partBody);
      if (text !== '') return text;
    }
    return '';
  }
  if (!/^text\/plain/i.test(type)) return '';
  // nodemailer may end the encoded body with a line break of its own; it isn't content.
  return decodeBody(body.replace(/\r?\n$/, ''), headers['content-transfer-encoding']);
}

/** Parses a raw RFC 822 message. */
export function parseMail(raw: Buffer | string): ParsedMail {
  const { head, body } = splitHead(Buffer.isBuffer(raw) ? raw.toString('latin1') : raw);
  const headers = parseHeaders(head);
  return { headers, text: textOf(headers, body) };
}

/** The metadata and the message of a `uploadType=multipart` Gmail upload. */
export async function uploadedMail(
  request: Request,
): Promise<{ metadata: Record<string, unknown>; headers: Record<string, string>; text: string }> {
  const boundary = boundaryOf(request.headers.get('content-type') ?? undefined);
  if (!boundary) throw new Error('not a multipart upload');
  const body = Buffer.from(await request.arrayBuffer()).toString('latin1');
  const [meta, media] = splitMultipart(body, boundary).map(splitHead);
  if (!meta || !media) throw new Error('upload is missing a part');
  const metadata = JSON.parse(Buffer.from(meta.body, 'latin1').toString('utf8')) as Record<
    string,
    unknown
  >;
  return { metadata, ...parseMail(media.body) };
}
