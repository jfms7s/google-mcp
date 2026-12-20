import { randomBytes } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { LEVELS, maxCreatableLevel, type Level } from '../access.js';
import type { Keyring } from '../config.js';
import { seal, unseal } from '../crypto/seal.js';
import { newPersonalToken } from '../crypto/tokens.js';
import { sign, verify } from '../crypto/signed.js';
import type { GoogleAccess } from '../google/oauth.js';
import type { AllowedEntry, Person, Store } from '../store/store.js';
import type { Html } from './html.js';
import {
  NOT_INVITED,
  adminPage,
  homePage,
  messagePage,
  newTokenPage,
  privacyPage,
  signedOutPage,
} from './pages.js';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  STATE_COOKIE,
  STATE_TTL_MS,
  csrfToken,
  csrfValid,
  issueSession,
  parseCookies,
  readSession,
  type Session,
} from './session.js';

export type WebDeps = {
  store: Store;
  google: Pick<GoogleAccess, 'authUrl' | 'exchange' | 'revoke' | 'drop'>;
  keys: Keyring;
  sessionSecret: Buffer;
  publicUrl: URL;
  ownerEmail: string;
};

type Signed = { person: Person; session: Session; csrf: string };

const SIGN_IN_FAILED = 'Sign-in failed, try again.';
const EMAIL_TAKEN = 'This email is already linked to another Google account. Ask the owner.';
const EMAIL = /^[^\s@]+@[^\s@]+$/;

const isEmailTaken = (error: unknown): boolean => {
  const { code, message } = error as { code?: string; message?: string };
  return code === 'SQLITE_CONSTRAINT_UNIQUE' && (message ?? '').includes('people.email');
};

export function webRouter(deps: WebDeps): express.Router {
  const { store, google, keys, sessionSecret, publicUrl } = deps;
  const ownerEmail = deps.ownerEmail.trim().toLowerCase();
  const secure = publicUrl.protocol === 'https:';
  const router = express.Router();

  router.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff',
    });
    next();
  });

  const page = (res: Response, status: number, body: Html): void => {
    res.status(status).type('html').send(body.value);
  };

  const cookieOptions = (maxAge: number) => ({
    httpOnly: true,
    secure,
    sameSite: 'lax' as const,
    maxAge,
    path: '/',
  });

  const current = (req: Request): Signed | undefined => {
    const cookies = parseCookies(req.headers.cookie);
    const session = readSession(cookies[SESSION_COOKIE], sessionSecret, Date.now());
    if (!session) return undefined;
    const person = store.getPerson(session.personId);
    if (!person || person.googleSub !== session.sub) return undefined;
    return { person, session, csrf: csrfToken(session, sessionSecret) };
  };

  const isOwner = (person: Person): boolean => person.email === ownerEmail;

  const body = (req: Request): Record<string, unknown> =>
    (req.body ?? {}) as Record<string, unknown>;
  const field = (req: Request, name: string): string => {
    const v = body(req)[name];
    return typeof v === 'string' ? v : '';
  };

  /** Signed in with a matching csrf field, or the response is already sent. */
  const postAuth = (req: Request, res: Response, ownerRequired = false): Signed | undefined => {
    const signed = current(req);
    if (!signed || (ownerRequired && !isOwner(signed.person))) {
      if (ownerRequired) page(res, 404, messagePage('Not found', 'Not found.'));
      else res.redirect(303, '/');
      return undefined;
    }
    if (!csrfValid(body(req).csrf, signed.session, sessionSecret)) {
      page(
        res,
        403,
        messagePage('Forbidden', 'Invalid form token. Reload the page and try again.'),
      );
      return undefined;
    }
    return signed;
  };

  /** Deletes the person and, best effort, ends the Google grant. */
  const disconnect = async (person: Person): Promise<void> => {
    try {
      await google.revoke(unseal(person.sealedRefreshToken, `person:${person.googleSub}`, keys));
    } catch {
      // Best effort: the local data goes either way.
    }
    store.deletePerson(person.id);
    google.drop(person.id);
  };

  const revokeQuietly = async (refreshToken: string): Promise<void> => {
    try {
      await google.revoke(refreshToken);
    } catch {
      // Nothing was stored; a failed revoke leaves nothing to clean up here.
    }
  };

  router.get('/', (req, res) => {
    const signed = current(req);
    if (!signed) return page(res, 200, signedOutPage());
    page(
      res,
      200,
      homePage({
        person: signed.person,
        tokens: store.listTokens(signed.person.id),
        csrf: signed.csrf,
        isOwner: isOwner(signed.person),
      }),
    );
  });

  router.get('/privacy', (_req, res) => page(res, 200, privacyPage()));

  router.get('/auth/google', (_req, res) => {
    const state = randomBytes(32).toString('base64url');
    res.cookie(STATE_COOKIE, sign(state, sessionSecret), cookieOptions(STATE_TTL_MS));
    res.redirect(google.authUrl(state));
  });

  router.get('/auth/callback', async (req, res) => {
    const cookie = parseCookies(req.headers.cookie)[STATE_COOKIE];
    const state = cookie ? verify(cookie, sessionSecret) : undefined;
    if (!state || req.query.state !== state) {
      return page(res, 400, messagePage('Sign-in failed', SIGN_IN_FAILED));
    }
    res.clearCookie(STATE_COOKIE, { ...cookieOptions(0), maxAge: undefined });
    const code = req.query.code;
    if (typeof code !== 'string' || code === '') {
      return page(res, 400, messagePage('Sign-in failed', SIGN_IN_FAILED));
    }

    let exchanged;
    try {
      exchanged = await google.exchange(code);
    } catch {
      return page(res, 400, messagePage('Sign-in failed', SIGN_IN_FAILED));
    }
    const email = exchanged.email.trim().toLowerCase();
    if (!exchanged.emailVerified || !(email === ownerEmail || store.isAllowed(email))) {
      await revokeQuietly(exchanged.refreshToken);
      return page(res, 403, messagePage('Not invited', NOT_INVITED));
    }

    let person: Person;
    try {
      person = store.upsertPerson({
        googleSub: exchanged.sub,
        email,
        sealedRefreshToken: seal(exchanged.refreshToken, `person:${exchanged.sub}`, keys),
        scopes: exchanged.scopes,
      });
    } catch (error) {
      if (!isEmailTaken(error)) throw error;
      await revokeQuietly(exchanged.refreshToken);
      return page(res, 409, messagePage('Sign-in failed', EMAIL_TAKEN));
    }
    // The previous refresh token is left alone: Google's revoke ends the whole grant,
    // the new token included.
    google.drop(person.id);
    res.cookie(
      SESSION_COOKIE,
      issueSession(person, sessionSecret, Date.now()),
      cookieOptions(SESSION_TTL_MS),
    );
    res.redirect(303, '/');
  });

  router.post('/tokens', (req, res) => {
    const signed = postAuth(req, res);
    if (!signed) return;
    const name = field(req, 'name').trim();
    const level = field(req, 'level');
    const max = maxCreatableLevel(signed.person.scopes);
    const fail = (message: string): void =>
      page(
        res,
        400,
        homePage({
          person: signed.person,
          tokens: store.listTokens(signed.person.id),
          csrf: signed.csrf,
          isOwner: isOwner(signed.person),
          error: message,
        }),
      );
    if (name.length < 1 || name.length > 64) return fail('The name must be 1 to 64 characters.');
    if (
      // Stryker disable next-line ConditionalExpression: equivalent. Without this check an undefined max gives LEVELS.indexOf(undefined) === -1, so the last clause refuses every valid level anyway.
      max === undefined ||
      !(LEVELS as readonly string[]).includes(level) ||
      LEVELS.indexOf(level as Level) > LEVELS.indexOf(max)
    ) {
      return fail('That level is not available for your Google approvals.');
    }
    const { token, hash } = newPersonalToken();
    store.createToken(signed.person.id, name, level as Level, hash);
    page(res, 200, newTokenPage(token));
  });

  router.post('/tokens/:id/revoke', (req, res) => {
    const signed = postAuth(req, res);
    if (!signed) return;
    const id = Number(req.params.id);
    if (Number.isSafeInteger(id) && id > 0) store.revokeToken(signed.person.id, id);
    res.redirect(303, '/');
  });

  router.post('/disconnect', async (req, res) => {
    const signed = postAuth(req, res);
    if (!signed) return;
    await disconnect(signed.person);
    res.clearCookie(SESSION_COOKIE, { ...cookieOptions(0), maxAge: undefined });
    res.redirect(303, '/');
  });

  router.post('/logout', (req, res) => {
    const signed = postAuth(req, res);
    if (!signed) return;
    res.clearCookie(SESSION_COOKIE, { ...cookieOptions(0), maxAge: undefined });
    res.redirect(303, '/');
  });

  const ownerOnly = (req: Request, res: Response): Signed | undefined => {
    const signed = current(req);
    if (!signed || !isOwner(signed.person)) {
      page(res, 404, messagePage('Not found', 'Not found.'));
      return undefined;
    }
    return signed;
  };

  const withOwner = (entries: AllowedEntry[]): AllowedEntry[] => {
    if (entries.some((e) => e.email === ownerEmail)) return entries;
    const person = store.getPersonByEmail(ownerEmail);
    return [
      {
        email: ownerEmail,
        addedAt: new Date(0),
        person: (person && { id: person.id, lastSeenAt: person.lastSeenAt }) ?? null,
      },
      ...entries,
    ];
  };

  const adminView = (res: Response, signed: Signed, status: number, error?: string): void =>
    page(
      res,
      status,
      adminPage({ entries: withOwner(store.listAllowed()), ownerEmail, csrf: signed.csrf, error }),
    );

  router.get('/admin', (req, res) => {
    const signed = ownerOnly(req, res);
    if (signed) adminView(res, signed, 200);
  });

  router.post('/admin/allow', (req, res) => {
    const signed = postAuth(req, res, true);
    if (!signed) return;
    const email = field(req, 'email').trim().toLowerCase();
    if (!EMAIL.test(email)) return adminView(res, signed, 400, 'Enter a valid email address.');
    store.allowEmail(email);
    res.redirect(303, '/admin');
  });

  router.post('/admin/remove', async (req, res) => {
    const signed = postAuth(req, res, true);
    if (!signed) return;
    const email = field(req, 'email').trim().toLowerCase();
    if (email === ownerEmail) return adminView(res, signed, 400, "The owner can't be removed.");
    // First, so a sign-in racing the slow Google revoke can't pass the allow check.
    store.disallowEmail(email);
    const person = store.getPersonByEmail(email);
    if (person) await disconnect(person);
    res.redirect(303, '/admin');
  });

  // Never show the error: it can carry internals.
  // Express recognises error handlers by their four parameters.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  router.use((_err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    page(res, 500, messagePage('Error', 'Something went wrong. Try again.'));
  });

  return router;
}
