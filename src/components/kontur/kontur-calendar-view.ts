import { isDateOnlyDueAt } from '@/lib/kanban/due-at';
import type { PersonalCalendarEvent } from '@/lib/kanban/keeper-events';
import { calendarMonth, calendarMonthCells, moscowDay } from './kontur-calendar-model';

/** Pure calendar view decisions: address, week arithmetic, connected-calendar feed. */
export type CalendarMode = 'month' | 'week' | 'agenda';
export type CalendarFeedState = 'connected' | 'not_connected' | 'disabled' | 'loading' | 'error';
export interface CalendarFeed { state: CalendarFeedState; events: PersonalCalendarEvent[] }
export interface CalendarUrlState { mode: CalendarMode; day: string | null }

const MODES = new Set<CalendarMode>(['month', 'week', 'agenda']);
const VIEW_KEY = 'calendarView';
const DAY_KEY = 'calendarDay';
const DAY_MS = 86_400_000;

export function readCalendarUrl(params: URLSearchParams): CalendarUrlState {
  const mode = params.get(VIEW_KEY);
  const day = params.get(DAY_KEY);
  return {
    mode: mode && MODES.has(mode as CalendarMode) ? mode as CalendarMode : 'month',
    day: day && isDateOnlyDueAt(day) ? day : null,
  };
}

/** Returns a new parameter set; month is the default and is not written. */
export function writeCalendarUrl(params: URLSearchParams, state: CalendarUrlState): URLSearchParams {
  const next = new URLSearchParams(params);
  if (state.mode === 'month') next.delete(VIEW_KEY); else next.set(VIEW_KEY, state.mode);
  if (state.day) next.set(DAY_KEY, state.day); else next.delete(DAY_KEY);
  return next;
}

export function clearCalendarUrl(params: URLSearchParams): URLSearchParams {
  return writeCalendarUrl(params, { mode: 'month', day: null });
}

export function shiftCalendarDay(day: string, count: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

export function calendarWeekCells(day: string): string[] {
  const weekday = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
  const monday = shiftCalendarDay(day, -weekday);
  return Array.from({ length: 7 }, (_, index) => shiftCalendarDay(monday, index));
}

export function calendarWeekRangeLabel(day: string): string {
  const cells = calendarWeekCells(day);
  const format = (value: string, withYear: boolean) => new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'short', timeZone: 'UTC', ...(withYear ? { year: 'numeric' as const } : {}),
  }).format(new Date(`${value}T12:00:00Z`));
  return `${format(cells[0], false)} – ${format(cells[6], true)}`;
}

/** Days the connected calendar is read for; end is exclusive. The agenda reads nothing. */
export function calendarFetchRange(mode: CalendarMode, day: string): { from: string; to: string } | null {
  if (mode === 'agenda') return null;
  const cells = mode === 'week' ? calendarWeekCells(day) : calendarMonthCells(calendarMonth(day));
  return { from: cells[0], to: shiftCalendarDay(cells[cells.length - 1], 1) };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function validEvent(value: unknown): value is PersonalCalendarEvent {
  return isRecord(value) && typeof value.id === 'string' && typeof value.title === 'string'
    && typeof value.startTime === 'string' && typeof value.endTime === 'string' && typeof value.isAllDay === 'boolean'
    && Number.isFinite(Date.parse(value.startTime)) && Number.isFinite(Date.parse(value.endTime))
    && Date.parse(value.endTime) >= Date.parse(value.startTime);
}

const FAILED: CalendarFeed = { state: 'error', events: [] };

/** A response for a different account than the signed-in one is discarded. */
export function parseCalendarFeed(value: unknown, account: string): CalendarFeed {
  if (!isRecord(value) || value.subject !== account || !Array.isArray(value.events)) return FAILED;
  if (!['connected', 'not_connected', 'disabled'].includes(String(value.state))) return FAILED;
  if (!value.events.every(validEvent)) return FAILED;
  return { state: value.state as CalendarFeedState, events: value.events as PersonalCalendarEvent[] };
}

function eventDays(event: PersonalCalendarEvent): { first: string; last: string } | null {
  // All-day events are civil dates at UTC midnight with an exclusive end.
  if (event.isAllDay) {
    const first = event.startTime.slice(0, 10);
    const end = event.endTime.slice(0, 10);
    return { first, last: end > first ? shiftCalendarDay(end, -1) : first };
  }
  const start = Date.parse(event.startTime);
  const first = moscowDay(new Date(start));
  const last = moscowDay(new Date(Math.max(start, Date.parse(event.endTime) - 1)));
  return first && last ? { first, last } : null;
}

function compareEvents(left: PersonalCalendarEvent, right: PersonalCalendarEvent): number {
  return Number(right.isAllDay) - Number(left.isAllDay) || left.startTime.localeCompare(right.startTime) || left.id.localeCompare(right.id);
}

export function calendarEventsByDay(events: readonly PersonalCalendarEvent[], days: readonly string[]): Map<string, PersonalCalendarEvent[]> {
  const byDay = new Map<string, PersonalCalendarEvent[]>();
  const sorted = [...events].sort(compareEvents);
  for (const day of days) {
    const items = sorted.filter(event => { const span = eventDays(event); return !!span && span.first <= day && day <= span.last; });
    if (items.length) byDay.set(day, items);
  }
  return byDay;
}

export function calendarEventTime(event: PersonalCalendarEvent): string {
  if (event.isAllDay) return 'весь день';
  const format = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit', hour12: false });
  return `${format.format(new Date(event.startTime))}–${format.format(new Date(event.endTime))}`;
}
