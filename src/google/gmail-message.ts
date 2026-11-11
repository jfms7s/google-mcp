import { gmail, type gmail_v1 } from '@googleapis/gmail';
import type { OAuth2Client } from 'google-auth-library';
import { htmlToPlain } from '../text.js';

type Part = gmail_v1.Schema$MessagePart;

const ME = 'me';

/** A Gmail client acting for the person whose OAuth client is given. */
export function gmailApi(auth: OAuth2Client): gmail_v1.Gmail {
  // @googleapis/gmail bundles its own google-auth-library copy, so the types differ
  // even though the object is the same kind of client.
  return gmail({ version: 'v1', auth: auth as unknown as gmail_v1.Options['auth'] });
}

export function header(part: Part | undefined, name: string): string {
  const lower = name.toLowerCase();
  return part?.headers?.find((h) => h.name?.toLowerCase() === lower)?.value ?? '';
}

export type Attachment = {
  attachment_id: string;
  part_id: string;
  filename: string;
  mime_type: string;
  size: number;
};

/** A text body part: inline data, or an attachmentId when Gmail left a large body out of line. */
export type BodyRef = { charset: string; data?: string; attachmentId?: string };

export type FoundAttachment = Attachment & { charset: string };

export type Walked = { plain?: BodyRef; html?: BodyRef; attachments: FoundAttachment[] };

/** What the model sees of an attachment: no internal decoding details. */
export const publicAttachment = (a: FoundAttachment): Attachment => ({
  attachment_id: a.attachment_id,
  part_id: a.part_id,
  filename: a.filename,
  mime_type: a.mime_type,
  size: a.size,
});

function charsetOf(part: Part): string {
  const match = /charset="?([^";\s]+)"?/i.exec(header(part, 'Content-Type'));
  return match?.[1] ?? 'utf-8';
}

/** Decodes bytes with the part's charset, falling back to UTF-8 for unknown labels. */
export function decodeBytes(bytes: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

/** Walks the MIME tree, keeping the first usable text/plain and text/html bodies. */
export function walk(part: Part | undefined, found: Walked = { attachments: [] }): Walked {
  if (!part) return found;
  const mime = (part.mimeType ?? '').toLowerCase();
  const attachmentId = part.body?.attachmentId ?? undefined;
  const isBody = (mime === 'text/plain' || mime === 'text/html') && !part.filename;
  if (isBody) {
    const ref: BodyRef = { charset: charsetOf(part) };
    if (attachmentId) ref.attachmentId = attachmentId;
    else if (part.body?.data) ref.data = part.body.data;
    else return found; // empty part counts as absent
    if (mime === 'text/plain') found.plain ??= ref;
    else found.html ??= ref;
  } else if (attachmentId) {
    found.attachments.push({
      attachment_id: attachmentId,
      part_id: part.partId ?? '',
      filename: part.filename ?? '',
      mime_type: mime,
      size: part.body?.size ?? 0,
      charset: charsetOf(part),
    });
  } else {
    for (const child of part.parts ?? []) walk(child, found);
  }
  return found;
}

/** The decoded bytes of an attachment (or of a body Gmail left out of line). */
export async function attachmentBytes(
  api: gmail_v1.Gmail,
  messageId: string,
  attachmentId: string,
): Promise<Buffer> {
  const res = await api.users.messages.attachments.get({
    userId: ME,
    messageId,
    id: attachmentId,
  });
  return Buffer.from(res.data.data ?? '', 'base64url');
}

async function refText(api: gmail_v1.Gmail, messageId: string, ref: BodyRef): Promise<string> {
  const bytes =
    ref.data === undefined && ref.attachmentId
      ? await attachmentBytes(api, messageId, ref.attachmentId)
      : Buffer.from(ref.data ?? '', 'base64url');
  return decodeBytes(bytes, ref.charset);
}

/** The text/plain body, else the HTML body converted to text. */
export async function bodyText(
  api: gmail_v1.Gmail,
  messageId: string,
  walked: Walked,
): Promise<string> {
  if (walked.plain) return refText(api, messageId, walked.plain);
  if (walked.html) return htmlToPlain(await refText(api, messageId, walked.html));
  return '';
}

/** A stored message's headers, text body and attachment list. Header values are raw strings. */
export type LoadedMessage = {
  id: string;
  threadId: string;
  from: string;
  to: string;
  cc: string;
  /** Present on drafts the person wrote; Gmail strips it from delivered mail. */
  bcc: string;
  replyTo: string;
  subject: string;
  date: string;
  messageId: string;
  inReplyTo: string;
  references: string;
  body: string;
  /** Whether a text/html body part sits anywhere in the tree (the body above is text only). */
  hasHtml: boolean;
  attachments: FoundAttachment[];
};

async function loaded(api: gmail_v1.Gmail, data: gmail_v1.Schema$Message): Promise<LoadedMessage> {
  const id = data.id ?? '';
  const payload = data.payload ?? undefined;
  const walked = walk(payload);
  return {
    id,
    threadId: data.threadId ?? '',
    from: header(payload, 'From'),
    to: header(payload, 'To'),
    cc: header(payload, 'Cc'),
    bcc: header(payload, 'Bcc'),
    replyTo: header(payload, 'Reply-To'),
    subject: header(payload, 'Subject'),
    date: header(payload, 'Date'),
    messageId: header(payload, 'Message-ID'),
    inReplyTo: header(payload, 'In-Reply-To'),
    references: header(payload, 'References'),
    body: await bodyText(api, id, walked),
    hasHtml: walked.html !== undefined,
    attachments: walked.attachments,
  };
}

/** Reads one message in full. */
export async function loadMessage(api: gmail_v1.Gmail, id: string): Promise<LoadedMessage> {
  const { data } = await api.users.messages.get({ userId: ME, id, format: 'full' });
  return loaded(api, data);
}

/** Reads one draft in full: its message, plus the draft id. */
export async function loadDraft(
  api: gmail_v1.Gmail,
  draftId: string,
): Promise<LoadedMessage & { draftId: string }> {
  const { data } = await api.users.drafts.get({ userId: ME, id: draftId, format: 'full' });
  return { ...(await loaded(api, data.message ?? {})), draftId: data.id ?? draftId };
}
