import { isDateOnlyDueAt } from './due-at';
import { KeeperApiError } from './keeper-calendar';

/** The only event fields that may leave the server. */
export interface PersonalCalendarEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  isAllDay: boolean;
}

const DAY_MS = 86_400_000;
/** A month grid is six weeks; anything longer is not a calendar view. */
const MAX_RANGE_DAYS = 43;

/** Pure decision: a bounded, forward range of real civil days, end exclusive. */
export function calendarEventsRange(from: string, to: string): { from: string; to: string } | null {
  if (!isDateOnlyDueAt(from) || !isDateOnlyDueAt(to) || to <= from) return null;
  return Date.parse(to) - Date.parse(from) > MAX_RANGE_DAYS * DAY_MS ? null : { from, to };
}

export function shiftDay(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parseEvent(item: unknown): PersonalCalendarEvent {
  if (!isRecord(item) || typeof item.id !== 'string' || (item.title !== null && item.title !== undefined && typeof item.title !== 'string')
    || typeof item.startTime !== 'string' || typeof item.endTime !== 'string') throw new KeeperApiError(502, 'invalid keeper event');
  const start = Date.parse(item.startTime);
  const end = Date.parse(item.endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new KeeperApiError(502, 'invalid keeper event');
  // Deliberate allowlist: no account, calendar id, location, description or URL.
  return {
    id: item.id.slice(0, 512), title: (typeof item.title === 'string' ? item.title : '').slice(0, 1000),
    startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(), isAllDay: item.isAllDay === true,
  };
}

/** Pure: a malformed upstream list is an error, never a false empty calendar. */
export function parseKeeperEvents(payload: unknown): PersonalCalendarEvent[] {
  if (!Array.isArray(payload) || payload.length > 5000) throw new KeeperApiError(502, 'invalid keeper event list');
  return payload.map(parseEvent);
}

/** Read contract: Keeper GET /api/v1/events?from&to&timezone&calendarId. */
export async function keeperReadEvents(baseUrl: string, bearer: string, calendarId: string,
  from: string, to: string, timeZone: string): Promise<PersonalCalendarEvent[]> {
  const query = new URLSearchParams({ from, to, timezone: timeZone, calendarId });
  const response = await fetch(`${baseUrl}/api/v1/events?${query}`, {
    headers: { Authorization: `Bearer ${bearer}` }, cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new KeeperApiError(response.status, 'keeper event read failed');
  return parseKeeperEvents(await response.json());
}
