import { calendar, type calendar_v3 } from '@googleapis/calendar';
import type { OAuth2Client } from 'google-auth-library';
import { clip } from '../text.js';
import { hasOffset, toRfc3339 } from '../time.js';

const DESCRIPTION_MAX = 2_000;

export type Event = calendar_v3.Schema$Event;

/**
 * @googleapis/calendar bundles its own google-auth-library copy, so the types differ
 * even though the object is the same kind of client.
 */
export const calendarApi = (auth: OAuth2Client): calendar_v3.Calendar =>
  calendar({ version: 'v3', auth: auth as unknown as calendar_v3.Options['auth'] });

/** The start or end of an event: a dateTime, or a plain date for all-day events. */
export const when = (t: calendar_v3.Schema$EventDateTime | undefined): string =>
  t?.dateTime ?? t?.date ?? '';

export function shapeEvent(e: Event, calendarId: string) {
  return {
    id: e.id,
    calendar_id: calendarId,
    summary: e.summary ?? '',
    start: when(e.start ?? undefined),
    end: when(e.end ?? undefined),
    all_day: Boolean(e.start?.date),
    location: e.location ?? '',
    organizer: e.organizer?.email ?? '',
    attendees: (e.attendees ?? []).map((a) => ({ email: a.email, response: a.responseStatus })),
    description: clip(e.description ?? '', 0, DESCRIPTION_MAX).text,
    html_link: e.htmlLink ?? '',
    recurring_event_id: e.recurringEventId ?? null,
  };
}

/**
 * A calendar's time zone (default: the person's primary calendar), fetched at most once
 * per calendar id per converter (each MCP request builds its tools fresh), and only when
 * an input has no offset.
 */
export function zoneConverter(api: calendar_v3.Calendar): {
  timeZone(calendarId?: string): Promise<string>;
  convert(input: string, calendarId?: string): Promise<string>;
} {
  const zones = new Map<string, Promise<string>>();
  const timeZone = (calendarId = 'primary'): Promise<string> => {
    let zone = zones.get(calendarId);
    if (!zone) {
      zone = api.calendarList.get({ calendarId }).then((r) => r.data.timeZone ?? 'UTC');
      zones.set(calendarId, zone);
    }
    return zone;
  };
  return {
    timeZone,
    convert: async (input, calendarId) =>
      toRfc3339(input, hasOffset(input) ? 'UTC' : await timeZone(calendarId)),
  };
}

/** Attendee emails that aren't the person. */
export function others(
  attendees: { email?: string | null; self?: boolean | null }[] | undefined,
  self: string,
): string[] {
  const me = self.toLowerCase();
  return (attendees ?? [])
    .filter((a) => a.email && !a.self && a.email.toLowerCase() !== me)
    .map((a) => a.email as string);
}
