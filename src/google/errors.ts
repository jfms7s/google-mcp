import type { Level } from '../access.js';
import { SealError } from '../crypto/seal.js';

export class ReauthRequired extends Error {
  constructor() {
    super('Google access was revoked or expired');
    this.name = 'ReauthRequired';
  }
}

export class ScopeMissing extends Error {
  constructor() {
    super('A required Google scope was not approved');
    this.name = 'ScopeMissing';
  }
}

/**
 * A mistake in the caller's input; its message is shown to the model verbatim, so it
 * must never contain server-side data (only a short, capped echo of the caller's own input).
 */
export class InvalidInput extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidInput';
  }
}

type Shape = {
  status?: number;
  /** The request's HTTP method, upper-cased; the redactor keeps it. */
  method?: string;
  /** The request's host (the redactor keeps the URL without its query). */
  host?: string;
  oauthError?: string;
  reasons: string[];
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function hostOf(url: unknown): string | undefined {
  if (url instanceof URL) return url.host;
  if (typeof url !== 'string') return undefined;
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/** Pulls only the status and Google's short machine-readable codes out of an error. */
function shapeOf(error: unknown): Shape {
  const shape: Shape = { reasons: [] };
  const config = asRecord(asRecord(error)?.['config']);
  const method = config?.['method'];
  if (typeof method === 'string') shape.method = method.toUpperCase();
  shape.host = hostOf(config?.['url']);
  const response = asRecord(asRecord(error)?.['response']);
  if (typeof response?.['status'] === 'number') shape.status = response['status'];
  const body = asRecord(response?.['data']);
  const inner = body?.['error'];
  if (typeof inner === 'string') shape.oauthError = inner;
  const innerRecord = asRecord(inner);
  if (innerRecord) {
    const errors = innerRecord['errors'];
    if (Array.isArray(errors)) {
      for (const e of errors) {
        const reason = asRecord(e)?.['reason'];
        if (typeof reason === 'string') shape.reasons.push(reason);
      }
    }
    const details = innerRecord['details'];
    if (Array.isArray(details)) {
      for (const d of details) {
        const reason = asRecord(d)?.['reason'];
        if (typeof reason === 'string') shape.reasons.push(reason);
      }
    }
  }
  return shape;
}

/** Whether Google says the person's grant is gone, so the cached client must be dropped. */
export function isReauth(error: unknown): boolean {
  if (error instanceof ReauthRequired) return true;
  const { status, oauthError } = shapeOf(error);
  if (isMisconfigured(oauthError)) return false;
  return oauthError === 'invalid_grant' || status === 401;
}

/** The token endpoint rejecting our own client: a server setup mistake, not the person's grant. */
function isMisconfigured(oauthError: string | undefined): boolean {
  return oauthError === 'invalid_client' || oauthError === 'unauthorized_client';
}

/** The copy for a grant that is gone or can't be unsealed. */
export function reauthCopy(publicUrl: URL): string {
  return `Your Google access was revoked or expired. Sign in again at ${publicUrl.href.replace(/\/$/, '')}.`;
}

/** The copy for a Google scope the person has not approved yet. */
export function approveCopy(publicUrl: URL): string {
  return `Approve the new permissions at ${publicUrl.href.replace(/\/$/, '')}.`;
}

/** The copy for a call above the token's level. */
export function levelCopy(have: Level, need: Level): string {
  return `This token's level (${have}) can't do this; it needs ${need}.`;
}

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

/** Token refreshes are POSTs but change nothing, so they never count as writes. */
const TOKEN_HOST = 'oauth2.googleapis.com';

/** A write is never retried, so a 5xx or a lost response leaves its outcome unknown. */
const WRITE_UNCLEAR =
  "Google didn't answer clearly; this change may or may not have gone through. Check before trying again.";

/**
 * User-facing text for a Google failure. Built only from the status and Google's
 * short error codes: never the request URL, headers, response body or query text.
 */
export function describeError(error: unknown, publicUrl: URL): string {
  const reauth = reauthCopy(publicUrl);
  const approve = approveCopy(publicUrl);
  if (error instanceof ReauthRequired || error instanceof SealError) return reauth;
  if (error instanceof ScopeMissing) return approve;
  if (error instanceof InvalidInput) return error.message;
  const { status, oauthError, reasons, method, host } = shapeOf(error);
  if (isMisconfigured(oauthError)) {
    return 'Google sign-in is misconfigured on the server; tell the owner.';
  }
  if (oauthError === 'invalid_grant' || status === 401) return reauth;
  if (
    status === 403 &&
    (reasons.includes('insufficientPermissions') ||
      reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT'))
  ) {
    return approve;
  }
  if (status === 404) return 'Not found.';
  const write = method !== undefined && !SAFE_METHODS.includes(method) && host !== TOKEN_HOST;
  if (write && (status === undefined || status >= 500)) return WRITE_UNCLEAR;
  if (status === 429 || (status !== undefined && status >= 500)) {
    return 'Google is rate-limiting or unavailable; try again shortly.';
  }
  return status === undefined ? 'Google error.' : `Google error ${status}.`;
}
