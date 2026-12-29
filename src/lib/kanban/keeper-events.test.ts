import { describe, expect, it } from 'vitest';
import { calendarEventsRange, parseKeeperEvents } from './keeper-events';

describe('calendar read range decision', () => {
  it('accepts a bounded forward range of real days', () => {
    expect(calendarEventsRange('2026-11-30', '2027-01-11')).toEqual({ from: '2026-11-30', to: '2027-01-11' });
  });
  it('refuses bad, backwards and too long ranges', () => {
    for (const [from, to] of [['bad', '2026-12-01'], ['2026-12-02', '2026-12-01'], ['2026-12-01', '2026-12-01'], ['2026-01-01', '2026-12-01'], ['2026-02-30', '2026-03-05']]) {
      expect(calendarEventsRange(from, to)).toBeNull();
    }
  });
});

describe('Keeper event allowlist', () => {
  const event = { id: 'e', title: 'Синтетика', calendarId: 'cal', startTime: '2026-11-07T10:00:00Z', endTime: '2026-11-07T11:00:00Z', isAllDay: false, location: 'secret', description: 'secret' };
  it('keeps only id, title, times and all-day flag', () => {
    expect(parseKeeperEvents([event, { ...event, id: 'n', title: null }])).toEqual([
      { id: 'e', title: 'Синтетика', startTime: '2026-11-07T10:00:00.000Z', endTime: '2026-11-07T11:00:00.000Z', isAllDay: false },
      { id: 'n', title: '', startTime: '2026-11-07T10:00:00.000Z', endTime: '2026-11-07T11:00:00.000Z', isAllDay: false },
    ]);
  });
  it('rejects malformed payloads instead of returning a false empty calendar', () => {
    expect(() => parseKeeperEvents({ events: [] })).toThrow();
    expect(() => parseKeeperEvents([{ ...event, startTime: 'bad' }])).toThrow();
    expect(() => parseKeeperEvents([{ ...event, endTime: '2026-11-07T09:00:00Z' }])).toThrow();
  });
});
