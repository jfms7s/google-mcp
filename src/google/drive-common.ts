import { drive, type drive_v3 } from '@googleapis/drive';
import type { OAuth2Client } from 'google-auth-library';

export const MB = 1024 * 1024;

export const FOLDER = 'application/vnd.google-apps.folder';
export const SHORTCUT = 'application/vnd.google-apps.shortcut';
export const DOC = 'application/vnd.google-apps.document';
export const SHEET = 'application/vnd.google-apps.spreadsheet';
export const SLIDES = 'application/vnd.google-apps.presentation';

export const FILE_FIELDS =
  'id, name, mimeType, modifiedTime, size, owners(emailAddress), webViewLink, parents, shortcutDetails(targetId, targetMimeType)';

/**
 * The @googleapis packages bundle their own google-auth-library copies, so the types
 * differ even though the object is the same kind of client.
 */
export const driveApi = (auth: OAuth2Client): drive_v3.Drive =>
  drive({ version: 'v3', auth: auth as unknown as drive_v3.Options['auth'] });

export const escapeLiteral = (value: string): string => value.replace(/[\\']/g, (c) => `\\${c}`);

export const mbText = (bytes: number): string => String(Number((bytes / MB).toFixed(1)));

export function shapeFile(f: drive_v3.Schema$File) {
  return {
    id: f.id,
    name: f.name ?? '',
    mime_type: f.mimeType ?? '',
    modified_time: f.modifiedTime ?? null,
    size: f.size === undefined || f.size === null ? null : Number(f.size),
    owners: (f.owners ?? []).map((o) => o.emailAddress),
    web_view_link: f.webViewLink ?? '',
    parents: f.parents ?? [],
  };
}
