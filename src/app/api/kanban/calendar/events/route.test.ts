import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ identity: vi.fn(), credentials: vi.fn() }));
vi.mock('@/lib/auth/board-human', () => ({ boardHumanIdentityFromRequest: mocks.identity }));
vi.mock('@/lib/kanban/keeper-credentials', () => ({ keeperCredentialForUser: mocks.credentials }));
import { GET } from './route';

const BASE = 'http://localhost/api/kanban/calendar/events';
const make = (query = 'from=2026-11-30&to=2027-01-11', headers?: Record<string, string>) => new NextRequest(`${BASE}?${query}`, { headers });
const event = {
  id: 'event', title: 'Only mine', calendarId: 'calendar-nikita', startTime: '2026-12-07T10:00:00Z', endTime: '2026-12-07T11:00:00Z',
  isAllDay: false, location: 'Never exposed', description: 'Never exposed', bearer: 'Never exposed',
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.identity.mockResolvedValue({ username: 'nikita', scope: 'work' });
  mocks.credentials.mockImplementation(async (name: string) => name === 'nikita' ? { bearer: 'synthetic-nikita', calendarId: 'calendar-nikita' } : null);
  process.env.KEEPER_API_URL = 'http://keeper.test';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([event]), { status: 200 })));
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.KEEPER_API_URL; });

describe('private calendar read endpoint', () => {
  it('rejects unauthenticated and bearer requests without calling Keeper', async () => {
    mocks.identity.mockResolvedValue(null);
    expect((await GET(make())).status).toBe(401);
    mocks.identity.mockResolvedValue({ username: 'nikita', scope: 'work' });
    expect((await GET(make(undefined, { authorization: 'Bearer service' }))).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads only the caller\'s own calendar and returns allowlisted fields', async () => {
    const response = await GET(make('from=2026-11-30&to=2027-01-11&username=oleg&calendarId=foreign'));
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.credentials).toHaveBeenCalledWith('nikita');
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    const target = new URL(String(url));
    expect(target.searchParams.get('calendarId')).toBe('calendar-nikita');
    expect(target.searchParams.get('timezone')).toBe('Europe/Moscow');
    expect(init?.headers).toEqual({ Authorization: 'Bearer synthetic-nikita' });
    expect(init?.cache).toBe('no-store');
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ state: 'connected', subject: 'nikita' });
    expect(text).toContain('Only mine');
    expect(text).not.toMatch(/Never exposed|synthetic-nikita|calendar-nikita/);
  });

  it('does not fall back to another user\'s credential', async () => {
    mocks.identity.mockResolvedValue({ username: 'oleg', scope: 'work' });
    expect(await (await GET(make())).json()).toMatchObject({ state: 'not_connected', subject: 'oleg', events: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects invalid, backwards and unbounded ranges', async () => {
    for (const query of ['from=bad&to=2026-12-01', 'from=2026-12-02&to=2026-12-01', 'from=2026-01-01&to=2026-12-01', '']) {
      expect((await GET(make(query))).status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed with a generic error for store and upstream failures', async () => {
    mocks.credentials.mockRejectedValueOnce(new Error('secret internal detail'));
    const failed = await GET(make());
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: 'personal_calendar_unavailable' });
    vi.mocked(fetch).mockResolvedValueOnce(new Response('secret internal detail', { status: 401 }));
    expect((await GET(make())).status).toBe(502);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ events: [] })));
    expect((await GET(make())).status).toBe(502);
  });

  it('reports a disabled bridge and refuses accounts without the bridge', async () => {
    delete process.env.KEEPER_API_URL;
    expect(await (await GET(make())).json()).toEqual({ state: 'disabled', subject: 'nikita', events: [] });
    mocks.identity.mockResolvedValue({ username: 'stranger', scope: 'work' });
    expect((await GET(make())).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
});
