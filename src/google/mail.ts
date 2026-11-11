import addressparser from 'nodemailer/lib/addressparser';
import MailComposer from 'nodemailer/lib/mail-composer';
import { InvalidInput } from './errors.js';
import type { LoadedMessage } from './gmail-message.js';

export type OutgoingMail = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  attachments: { filename: string; mimeType: string; content?: Buffer; size: number }[];
};

const MAX_RECIPIENTS = 50;
const MAX_SUBJECT = 500;
const MAX_BODY = 100_000;

const ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+$/;
const WRAPPED = /^(.*)<([^<>]*)>$/s;
const LINE_BREAK = /[\r\n]/;

type Mailbox = { name: string; address: string };

const notAnAddress = (raw: string): InvalidInput =>
  new InvalidInput(`"${raw.slice(0, 100)}" isn't an email address.`);

function unquote(name: string): string {
  const quoted = /^"(.*)"$/s.exec(name);
  return quoted ? quoted[1]!.replace(/\\(.)/g, '$1') : name;
}

/** Splits `Name <a@b>` or `a@b` into its parts, refusing anything else. */
function mailbox(raw: string): Mailbox {
  const trimmed = raw.trim();
  const wrapped = WRAPPED.exec(trimmed);
  const name = wrapped ? unquote(wrapped[1]!.trim()) : '';
  const address = wrapped ? wrapped[2]!.trim() : trimmed;
  if (/[<>]/.test(name) || !ADDRESS.test(address)) throw notAnAddress(raw);
  return { name, address };
}

/** How a mailbox reads in a header: the name quoted when it holds address punctuation. */
function shown({ name, address }: Mailbox): string {
  if (!name) return address;
  const display = /[",;:<>@()[\]\\.]/.test(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name;
  return `${display} <${address}>`;
}

/** Whether `raw` passes the address rule, without saying what it is. */
export function isAddress(raw: string): boolean {
  try {
    mailbox(raw);
    return !LINE_BREAK.test(raw);
  } catch {
    return false;
  }
}

/** A stored address header (`To`, `Cc`, …) as one string per mailbox, groups flattened. */
export function splitAddresses(value: string): string[] {
  return addressparser(value, { flatten: true })
    .filter((m) => m.address)
    .map((m) => shown({ name: m.name, address: m.address }));
}

const recipients = (mail: OutgoingMail): string[] => [...mail.to, ...mail.cc, ...mail.bcc];

/** Refuses mail that breaks the line-break, address or size rules, before any Google call. */
export function checkMail(mail: OutgoingMail, opts: { needRecipient: boolean }): void {
  const all = recipients(mail);
  if (LINE_BREAK.test(mail.subject) || all.some((a) => LINE_BREAK.test(a))) {
    throw new InvalidInput("Line breaks aren't allowed in addresses or the subject.");
  }
  for (const address of all) mailbox(address);
  if (all.length > MAX_RECIPIENTS) {
    throw new InvalidInput(
      `That is ${all.length} recipients; the limit is ${MAX_RECIPIENTS} across to, cc and bcc.`,
    );
  }
  if (mail.subject.length > MAX_SUBJECT) {
    throw new InvalidInput(
      `The subject is ${mail.subject.length} characters; the limit is ${MAX_SUBJECT}.`,
    );
  }
  if (mail.body.length > MAX_BODY) {
    throw new InvalidInput(`The body is ${mail.body.length} characters; the limit is 100 000.`);
  }
  if (opts.needRecipient && all.length === 0) {
    throw new InvalidInput('Give at least one recipient in to, cc or bcc.');
  }
}

export type MailPreview = {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  attachments: { filename: string; mime_type: string; size: number }[];
  thread_id?: string;
};

/** Exactly what `composeMime` puts in the message, in the form the model sees. */
export function mailPreview(mail: OutgoingMail, from: string): MailPreview {
  const list = (addresses: string[]) => addresses.map((a) => shown(mailbox(a)));
  return {
    from,
    to: list(mail.to),
    cc: list(mail.cc),
    bcc: list(mail.bcc),
    subject: mail.subject,
    body: mail.body,
    attachments: mail.attachments.map((a) => ({
      filename: a.filename,
      mime_type: a.mimeType,
      size: a.size,
    })),
    ...(mail.threadId ? { thread_id: mail.threadId } : {}),
  };
}

/**
 * The raw RFC 822 message: text body only, Bcc kept (Gmail strips it when sending),
 * non-ASCII headers RFC 2047 encoded. Mailboxes go in already split so nodemailer
 * never re-parses a display name as more addresses.
 */
export async function composeMime(mail: OutgoingMail, from: string): Promise<Buffer> {
  const attachments = mail.attachments.map((a) => {
    if (!a.content) throw new Error('attachment content missing');
    return { filename: a.filename, contentType: a.mimeType, content: a.content };
  });
  const node = new MailComposer({
    from,
    to: mail.to.map(mailbox),
    cc: mail.cc.map(mailbox),
    bcc: mail.bcc.map(mailbox),
    subject: mail.subject,
    text: mail.body,
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
    ...(mail.references ? { references: mail.references } : {}),
    attachments,
    disableFileAccess: true,
    disableUrlAccess: true,
  }).compile();
  node.keepBcc = true;
  return node.build();
}

const MAX_QUOTED = 20_000;
const QUOTE_CUT = '\n[…quoted text cut]';

const addressOf = (shownMailbox: string): string =>
  (/<([^<>]*)>$/.exec(shownMailbox)?.[1] ?? shownMailbox).trim().toLowerCase();

/** The original body cut to the quote limit, with the cut marked. */
function cutOriginal(body: string): { text: string; cut: boolean } {
  return body.length > MAX_QUOTED
    ? { text: body.slice(0, MAX_QUOTED), cut: true }
    : { text: body, cut: false };
}

/**
 * Who a reply goes to: Reply-To else From, plus (reply-all) the original To and Cc as cc.
 * The person's own address (any case) and repeated addresses are left out.
 */
export function replyRecipients(
  original: LoadedMessage,
  self: string,
  replyAll: boolean,
): { to: string[]; cc: string[] } {
  const seen = new Set([self.trim().toLowerCase()]);
  let dropped = false;
  const fresh = (list: string[]): string[] =>
    list.filter((m) => {
      // A malformed stored address is skipped and never echoed.
      if (!isAddress(m)) {
        dropped = true;
        return false;
      }
      const key = addressOf(m);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const source = splitAddresses(original.replyTo || original.from);
  // Replying to your own message, Gmail writes to whoever you wrote to.
  const own = source.length > 0 && source.every((m) => addressOf(m) === self.trim().toLowerCase());
  const to = fresh(own ? splitAddresses(original.to) : source);
  if (to.length === 0 && dropped) {
    throw new InvalidInput(
      "The original message has a sender that isn't an email address; reply to it in Gmail.",
    );
  }
  const cc = replyAll
    ? fresh(
        own
          ? splitAddresses(original.cc)
          : [...splitAddresses(original.to), ...splitAddresses(original.cc)],
      )
    : [];
  return { to, cc };
}

/** The attribution line and the original body, each line prefixed `> `. */
export function quoteReply(original: LoadedMessage): string {
  const { text, cut } = cutOriginal(original.body);
  const quoted = text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
  return `On ${original.date}, ${original.from} wrote:\n${quoted}${cut ? QUOTE_CUT : ''}`;
}

/** The forwarded-message header block followed by the original body. */
export function forwardBlock(original: LoadedMessage): string {
  const { text, cut } = cutOriginal(original.body);
  return [
    '---------- Forwarded message ---------',
    `From: ${original.from}`,
    `Date: ${original.date}`,
    `Subject: ${original.subject}`,
    `To: ${original.to}`,
    '',
    `${text}${cut ? QUOTE_CUT : ''}`,
  ].join('\n');
}

/** Adds `Re:` or `Fwd:` unless the subject already starts with it (any case). */
export function prefixSubject(prefix: 'Re:' | 'Fwd:', subject: string): string {
  return subject.toLowerCase().startsWith(prefix.toLowerCase()) ? subject : `${prefix} ${subject}`;
}
