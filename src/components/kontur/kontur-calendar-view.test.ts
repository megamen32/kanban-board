import { describe, expect, it } from 'vitest';
import {
  calendarEventsByDay, calendarFetchRange, calendarWeekCells, calendarWeekRangeLabel,
  parseCalendarFeed, readCalendarUrl, shiftCalendarDay, writeCalendarUrl,
} from './kontur-calendar-view';

describe('shareable calendar address', () => {
  it('reads a valid mode and day and ignores anything else', () => {
    expect(readCalendarUrl(new URLSearchParams('calendarView=week&calendarDay=2026-12-31'))).toEqual({ mode: 'week', day: '2026-12-31' });
    expect(readCalendarUrl(new URLSearchParams('calendarView=agenda'))).toEqual({ mode: 'agenda', day: null });
    expect(readCalendarUrl(new URLSearchParams('calendarView=year&calendarDay=2026-02-30'))).toEqual({ mode: 'month', day: null });
    expect(readCalendarUrl(new URLSearchParams('calendarDay=<script>'))).toEqual({ mode: 'month', day: null });
  });

  it('writes only its own keys and keeps the rest of the board address', () => {
    const before = new URLSearchParams('screen=calendar&project=Demo&calendarView=week');
    const after = writeCalendarUrl(before, { mode: 'month', day: '2027-01-05' });
    expect(after.toString()).toBe('screen=calendar&project=Demo&calendarDay=2027-01-05');
    expect(before.get('calendarView')).toBe('week');
    expect(writeCalendarUrl(after, { mode: 'week', day: '2027-01-05' }).get('calendarView')).toBe('week');
  });
});

describe('week arithmetic', () => {
  it('starts on Monday and crosses years', () => {
    expect(calendarWeekCells('2026-12-31')).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    expect(calendarWeekCells('2026-12-28')[0]).toBe('2026-12-28');
    expect(calendarWeekCells('2027-01-03')[0]).toBe('2026-12-28');
    expect(shiftCalendarDay('2026-12-28', 7)).toBe('2027-01-04');
    expect(shiftCalendarDay('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('labels the visible week as a human date range', () => {
    expect(calendarWeekRangeLabel('2026-12-30')).toMatch(/^28 дек.*3 янв.* 2027/);
  });

  it('fetches exactly the visible days and nothing for the agenda', () => {
    expect(calendarFetchRange('week', '2026-12-30')).toEqual({ from: '2026-12-28', to: '2027-01-04' });
    expect(calendarFetchRange('month', '2026-12-15')).toEqual({ from: '2026-11-30', to: '2027-01-11' });
    expect(calendarFetchRange('agenda', '2026-12-15')).toBeNull();
  });
});

describe('connected calendar feed', () => {
  const event = { id: 'e1', title: 'Синтетическая встреча', startTime: '2026-12-29T07:00:00.000Z', endTime: '2026-12-29T08:00:00.000Z', isAllDay: false };

  it('accepts only the signed-in user\'s own feed', () => {
    expect(parseCalendarFeed({ state: 'connected', subject: 'alice', events: [event] }, 'alice')).toEqual({ state: 'connected', events: [event] });
    expect(parseCalendarFeed({ state: 'connected', subject: 'bob', events: [event] }, 'alice')).toEqual({ state: 'error', events: [] });
    expect(parseCalendarFeed({ state: 'not_connected', subject: 'alice', events: [] }, 'alice')).toEqual({ state: 'not_connected', events: [] });
    expect(parseCalendarFeed({ state: 'connected', subject: 'alice', events: [{ ...event, startTime: 'bad' }] }, 'alice')).toEqual({ state: 'error', events: [] });
    expect(parseCalendarFeed(null, 'alice')).toEqual({ state: 'error', events: [] });
  });

  it('places timed events on Moscow days and all-day events on their civil dates', () => {
    const late = { ...event, id: 'late', startTime: '2026-12-29T22:30:00.000Z', endTime: '2026-12-29T23:00:00.000Z' };
    const allDay = { ...event, id: 'all', isAllDay: true, startTime: '2026-12-30T00:00:00.000Z', endTime: '2027-01-01T00:00:00.000Z' };
    const byDay = calendarEventsByDay([late, allDay, event], ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
    expect(byDay.get('2026-12-29')?.map(item => item.id)).toEqual(['e1']);
    expect(byDay.get('2026-12-30')?.map(item => item.id)).toEqual(['all', 'late']);
    expect(byDay.get('2026-12-31')?.map(item => item.id)).toEqual(['all']);
    expect(byDay.has('2027-01-01')).toBe(false);
  });
});
