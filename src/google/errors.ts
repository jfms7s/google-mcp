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
  oauthError?: string;
  reasons: string[];
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Pulls only the status and Google's short machine-readable codes out of an error. */
function shapeOf(error: unknown): Shape {
  const shape: Shape = { reasons: [] };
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

/** The copy for a Google scope the person has not approved yet. */
export function reauthCopy(publicUrl: URL): string {
  return `Your Google access was revoked or expired. Sign in again at ${publicUrl.href.replace(/\/$/, '')}.`;
}

export function approveCopy(publicUrl: URL): string {
  return `Approve the new permissions at ${publicUrl.href.replace(/\/$/, '')}.`;
}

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
  const { status, oauthError, reasons } = shapeOf(error);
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
  if (status === 429 || (status !== undefined && status >= 500)) {
    return 'Google is rate-limiting or unavailable; try again shortly.';
  }
  return status === undefined ? 'Google error.' : `Google error ${status}.`;
}
