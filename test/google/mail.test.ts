import { describe, expect, it } from 'vitest';
import { InvalidInput } from '../../src/google/errors.js';
import type { LoadedMessage } from '../../src/google/gmail-message.js';
import {
  checkMail,
  composeMime,
  forwardBlock,
  mailPreview,
  prefixSubject,
  quoteReply,
  replyRecipients,
  type OutgoingMail,
} from '../../src/google/mail.js';
import { parseMail } from '../helpers/mime.js';

const LINE_BREAKS = "Line breaks aren't allowed in addresses or the subject.";

const mail = (over: Partial<OutgoingMail> = {}): OutgoingMail => ({
  to: ['ann@example.com'],
  cc: [],
  bcc: [],
  subject: 'Hi',
  body: 'Hello',
  attachments: [],
  ...over,
});

function refusal(m: OutgoingMail, needRecipient = true): string {
  try {
    checkMail(m, { needRecipient });
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidInput);
    return (error as Error).message;
  }
  throw new Error('checkMail accepted the mail');
}

describe('checkMail', () => {
  it('accepts a plain mail and a named address', () => {
    expect(() =>
      checkMail(mail({ to: ['"Zoë" <zoe@example.com>', 'Bob <bob@example.com>'] }), {
        needRecipient: true,
      }),
    ).not.toThrow();
  });

  it('subject with CRLF refused', () => {
    expect(refusal(mail({ subject: 'Hi\r\nBcc: x@evil.com' }))).toBe(LINE_BREAKS);
  });

  it('address with LF refused', () => {
    expect(refusal(mail({ cc: ['bob@example.com\nBcc: x@evil.com'] }))).toBe(LINE_BREAKS);
    expect(refusal(mail({ bcc: ['Bob\r <bob@example.com>'] }))).toBe(LINE_BREAKS);
  });

  it('a malformed address is refused with its first 100 characters', () => {
    expect(refusal(mail({ to: ['not an address'] }))).toBe(
      '"not an address" isn\'t an email address.',
    );
    const long = `${'x'.repeat(150)}@`;
    expect(refusal(mail({ to: [long] }))).toBe(`"${'x'.repeat(100)}" isn't an email address.`);
    expect(refusal(mail({ to: ['a@b.c, d@e.f'] }))).toBe('"a@b.c, d@e.f" isn\'t an email address.');
    expect(refusal(mail({ to: ['Ann <ann@example.com'] }))).toBe(
      '"Ann <ann@example.com" isn\'t an email address.',
    );
  });

  it('51 recipients refused', () => {
    const many = Array.from({ length: 17 }, (_, i) => `p${i}@example.com`);
    expect(() =>
      checkMail(mail({ to: many, cc: many, bcc: many.slice(0, 16) }), { needRecipient: true }),
    ).not.toThrow();
    expect(refusal(mail({ to: many, cc: many, bcc: many }))).toBe(
      'That is 51 recipients; the limit is 50 across to, cc and bcc.',
    );
  });

  it('a 501-char subject refused', () => {
    expect(() =>
      checkMail(mail({ subject: 's'.repeat(500) }), { needRecipient: true }),
    ).not.toThrow();
    expect(refusal(mail({ subject: 's'.repeat(501) }))).toBe(
      'The subject is 501 characters; the limit is 500.',
    );
  });

  it('100 001-char body refused', () => {
    expect(() =>
      checkMail(mail({ body: 'b'.repeat(100_000) }), { needRecipient: true }),
    ).not.toThrow();
    expect(refusal(mail({ body: 'b'.repeat(100_001) }))).toBe(
      'The body is 100001 characters; the limit is 100 000.',
    );
  });

  it('needs a recipient only when asked', () => {
    const none = mail({ to: [] });
    expect(refusal(none)).toBe('Give at least one recipient in to, cc or bcc.');
    expect(() => checkMail(none, { needRecipient: false })).not.toThrow();
  });
});

describe('mailPreview', () => {
  it('shows exactly what goes out, from the person', () => {
    const preview = mailPreview(
      mail({
        to: [' "Zoë" <zoe@example.com> '],
        bcc: ['b@example.com'],
        threadId: 't1',
        attachments: [{ filename: 'a.pdf', mimeType: 'application/pdf', size: 12 }],
      }),
      'me@example.com',
    );
    expect(preview).toEqual({
      from: 'me@example.com',
      to: ['Zoë <zoe@example.com>'],
      cc: [],
      bcc: ['b@example.com'],
      subject: 'Hi',
      body: 'Hello',
      attachments: [{ filename: 'a.pdf', mime_type: 'application/pdf', size: 12 }],
      thread_id: 't1',
    });
  });

  it('quotes a name with a comma and leaves out thread_id when there is none', () => {
    const preview = mailPreview(mail({ to: ['"Doe, Jo" <jo@example.com>'] }), 'me@example.com');
    expect(preview.to).toEqual(['"Doe, Jo" <jo@example.com>']);
    expect('thread_id' in preview).toBe(false);
  });
});

describe('composeMime', () => {
  it('"Zoë" <zoe@example.com> and subject "Ação" encode as RFC 2047 and decode back', async () => {
    const raw = await composeMime(
      mail({ to: ['"Zoë" <zoe@example.com>'], subject: 'Ação', body: 'Olá, até já ✓' }),
      'me@example.com',
    );
    const head = raw.toString('latin1').split(/\r\n\r\n/)[0]!;
    expect(head).not.toMatch(/[^\x00-\x7f]/);
    expect(head).toMatch(/^Subject: =\?UTF-8\?/m);
    expect(head).toMatch(/^To: =\?UTF-8\?/m);
    const parsed = parseMail(raw);
    expect(parsed.headers['to']).toBe('Zoë <zoe@example.com>');
    expect(parsed.headers['subject']).toBe('Ação');
    expect(parsed.headers['from']).toBe('me@example.com');
    expect(parsed.text).toBe('Olá, até já ✓');
  });

  it('bcc stays in the raw message', async () => {
    const raw = await composeMime(
      mail({ cc: ['c@example.com'], bcc: ['hidden@example.com'] }),
      'me@example.com',
    );
    const parsed = parseMail(raw);
    expect(parsed.headers['bcc']).toBe('hidden@example.com');
    expect(parsed.headers['cc']).toBe('c@example.com');
  });

  it('a name with a comma stays one recipient', async () => {
    const raw = await composeMime(mail({ to: ['"Doe, Jo" <jo@example.com>'] }), 'me@example.com');
    expect(parseMail(raw).headers['to']).toBe('"Doe, Jo" <jo@example.com>');
  });

  it('sets In-Reply-To and References when present, and only then', async () => {
    const reply = parseMail(
      await composeMime(
        mail({ inReplyTo: '<orig@example.com>', references: '<a@example.com> <orig@example.com>' }),
        'me@example.com',
      ),
    );
    expect(reply.headers['in-reply-to']).toBe('<orig@example.com>');
    expect(reply.headers['references']).toBe('<a@example.com> <orig@example.com>');
    const fresh = parseMail(await composeMime(mail(), 'me@example.com'));
    expect(fresh.headers['in-reply-to']).toBeUndefined();
    expect(fresh.headers['references']).toBeUndefined();
  });
});

const original = (over: Partial<LoadedMessage> = {}): LoadedMessage => ({
  id: 'orig',
  threadId: 'th',
  from: 'Ann <ann@example.com>',
  to: 'Me <me@example.com>, bob@example.com',
  cc: 'Cy <cy@example.com>, ANN@example.com',
  bcc: '',
  replyTo: '',
  subject: 'Plans',
  date: 'Tue, 10 Nov 2026 10:00:00 +0000',
  messageId: '<orig@x>',
  inReplyTo: '',
  references: '',
  body: 'line one\nline two',
  hasHtml: false,
  attachments: [],
  ...over,
});

describe('replyRecipients', () => {
  it('uses Reply-To over From', () => {
    const r = replyRecipients(
      original({ replyTo: 'Lists <list@example.com>' }),
      'me@example.com',
      false,
    );
    expect(r).toEqual({ to: ['Lists <list@example.com>'], cc: [] });
  });

  it('reply_all drops own address in any case and duplicates', () => {
    const r = replyRecipients(
      original({ to: 'ME@Example.com, bob@example.com, Bob <bob@example.com>' }),
      'me@example.com',
      true,
    );
    expect(r.to).toEqual(['Ann <ann@example.com>']);
    expect(r.cc).toEqual(['bob@example.com', 'Cy <cy@example.com>']);
  });
});

describe('replyRecipients with malformed stored addresses', () => {
  it('reply_all skips a malformed stored cc entry without echoing it', () => {
    const r = replyRecipients(
      original({ cc: 'Bad <secret-bad>, Cy <cy@example.com>' }),
      'me@example.com',
      true,
    );
    expect(r.cc).toEqual(['bob@example.com', 'Cy <cy@example.com>']);
  });

  it('refuses with generic copy when no valid to remains', () => {
    let message = '';
    try {
      replyRecipients(original({ from: 'Bad <secret-bad>' }), 'me@example.com', false);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe(
      "The original message has a sender that isn't an email address; reply to it in Gmail.",
    );
    expect(message).not.toContain('secret');
  });
});

describe('replyRecipients to your own message', () => {
  const sent = original({
    from: 'Me <ME@example.com>',
    to: 'Bob <bob@example.com>, me@example.com',
    cc: 'Cy <cy@example.com>, bob@example.com',
  });

  it('reply to own sent message goes to its original To', () => {
    expect(replyRecipients(sent, 'me@example.com', false)).toEqual({
      to: ['Bob <bob@example.com>'],
      cc: [],
    });
  });

  it('reply_all to own sent message adds original Cc, never self', () => {
    expect(replyRecipients(sent, 'me@example.com', true)).toEqual({
      to: ['Bob <bob@example.com>'],
      cc: ['Cy <cy@example.com>'],
    });
  });
});

describe('prefixSubject', () => {
  it('leaves "RE: x" alone and adds a missing prefix', () => {
    expect(prefixSubject('Re:', 'RE: x')).toBe('RE: x');
    expect(prefixSubject('Re:', 'x')).toBe('Re: x');
    expect(prefixSubject('Fwd:', 'fwd: x')).toBe('fwd: x');
    expect(prefixSubject('Fwd:', 'x')).toBe('Fwd: x');
  });
});

describe('quoteReply and forwardBlock', () => {
  it('quotes each line under an attribution', () => {
    expect(quoteReply(original())).toBe(
      'On Tue, 10 Nov 2026 10:00:00 +0000, Ann <ann@example.com> wrote:\n> line one\n> line two',
    );
  });

  it('cuts a long original', () => {
    const long = original({ body: 'a'.repeat(30_000) });
    expect(quoteReply(long)).toBe(
      `On Tue, 10 Nov 2026 10:00:00 +0000, Ann <ann@example.com> wrote:\n> ${'a'.repeat(20_000)}\n[…quoted text cut]`,
    );
    expect(forwardBlock(long).endsWith(`${'a'.repeat(20_000)}\n[…quoted text cut]`)).toBe(true);
  });

  it('builds the forwarded header block', () => {
    expect(forwardBlock(original())).toBe(
      '---------- Forwarded message ---------\nFrom: Ann <ann@example.com>\nDate: Tue, 10 Nov 2026 10:00:00 +0000\nSubject: Plans\nTo: Me <me@example.com>, bob@example.com\n\nline one\nline two',
    );
  });
});
