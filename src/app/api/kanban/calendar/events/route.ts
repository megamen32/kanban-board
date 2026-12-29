import { NextRequest, NextResponse } from 'next/server';
import { boardHumanIdentityFromRequest } from '@/lib/auth/board-human';
import { calendarBridgeUsername, keeperCalendarApiUrl, keeperCalendarPublicUrl, type BridgeIdentity } from '@/lib/kanban/keeper-config';
import { keeperCredentialForUser } from '@/lib/kanban/keeper-credentials';
import { calendarEventsRange, keeperReadEvents, shiftDay } from '@/lib/kanban/keeper-events';

export const dynamic = 'force-dynamic';
const TIME_ZONE = 'Europe/Moscow';

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' } });
}

/**
 * Read-only events of the signed-in person's own connected calendar for the
 * visible calendar range. The account comes only from the session, never from
 * the query, and nothing but id/title/times leaves the server.
 */
export async function GET(req: NextRequest) {
  if (req.headers.has('authorization')) return reply({ error: 'service_bearer_forbidden' }, 403);
  const identity = await boardHumanIdentityFromRequest(req);
  const username = calendarBridgeUsername(identity as BridgeIdentity | null);
  if (!username) return reply({ error: identity ? 'calendar_bridge_not_available_for_account' : 'authentication required' }, identity ? 403 : 401);
  const range = calendarEventsRange(req.nextUrl.searchParams.get('from') ?? '', req.nextUrl.searchParams.get('to') ?? '');
  if (!range) return reply({ error: 'invalid_calendar_range' }, 400);
  const baseUrl = keeperCalendarApiUrl();
  if (!baseUrl) return reply({ state: 'disabled', subject: username, events: [] });
  try {
    const credential = await keeperCredentialForUser(username);
    if (!credential) return reply({ state: 'not_connected', subject: username, events: [], publicUrl: keeperCalendarPublicUrl() });
    // One padding day on each side covers the Moscow offset; the UI places events by civil day.
    const events = await keeperReadEvents(baseUrl, credential.bearer, credential.calendarId,
      `${shiftDay(range.from, -1)}T00:00:00.000Z`, `${shiftDay(range.to, 1)}T00:00:00.000Z`, TIME_ZONE);
    return reply({ state: 'connected', subject: username, events });
  } catch {
    // Never return an upstream body, token, calendar id or credential-store detail.
    return reply({ error: 'personal_calendar_unavailable' }, 502);
  }
}
