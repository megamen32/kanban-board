import type { KonturSession } from './kontur-model';

export const LIVE_SESSION_LABELS = {
  running: 'В работе', waiting: 'Ожидает', idle: 'Нет активного хода',
  stopped: 'Остановлена', error: 'Ошибка', unknown: 'неизвестно',
} as const;
export type LiveSessionState = keyof typeof LIVE_SESSION_LABELS;
type ObservationTarget = Pick<KonturSession,
  'cardId' | 'cardVersion' | 'project' | 'operationId' | 'sessionId' | 'harness' | 'machine'>;

export interface ConfirmedSessionObservation {
  state: Exclude<LiveSessionState, 'unknown'>;
  source: 'agent-herder:agent_info';
  checkedAt: string;
  lastActivityAt: string | null;
}

export interface SessionObservation {
  /** Exact task version and native target. History never crosses this boundary. */
  bindingKey: string;
  cardVersion: number;
  sessionId: string | null;
  state: LiveSessionState;
  source: 'agent-herder:agent_info' | null;
  checkedAt: string | null;
  lastActivityAt: string | null;
  reason: string | null;
  /** Historical evidence only. It never supplies the current state or filters. */
  lastConfirmed: ConfirmedSessionObservation | null;
}

function nativeSessionId(session: ObservationTarget): string | null {
  return session.sessionId === LIVE_SESSION_LABELS.unknown ? null : session.sessionId;
}

function bindingKey(session: ObservationTarget): string {
  return JSON.stringify([session.cardId, session.cardVersion, session.project,
    session.operationId, session.machine, session.harness, nativeSessionId(session)]);
}

export function sessionObservationMatches(observation: SessionObservation | undefined,
  session: ObservationTarget): boolean {
  return Boolean(observation && observation.bindingKey === bindingKey(session));
}

function observationDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
}

/** Parse only the already-authorized, read-only exact-session response. */
export function sessionObservation(value: unknown, session: ObservationTarget): SessionObservation | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  const expectedId = nativeSessionId(session);
  if (data.cardId !== session.cardId || data.operationId !== session.operationId || data.sessionId !== expectedId
    || !Number.isSafeInteger(data.cardVersion) || data.cardVersion !== session.cardVersion
    || typeof data.state !== 'string' || !Object.hasOwn(LIVE_SESSION_LABELS, data.state)) return null;
  const source = data.source === 'agent-herder:agent_info' ? data.source : null;
  const checkedAt = source && observationDate(data.checkedAt) ? data.checkedAt : null;
  if (data.state !== 'unknown' && (!source || !checkedAt)) return null;
  const state = data.state as LiveSessionState;
  const lastActivityAt = source && checkedAt && observationDate(data.lastActivityAt) ? data.lastActivityAt : null;
  return {
    bindingKey: bindingKey(session), cardVersion: session.cardVersion, sessionId: expectedId,
    state, source, checkedAt, lastActivityAt,
    reason: typeof data.reason === 'string' ? data.reason.slice(0, 1000) : null,
    lastConfirmed: state !== 'unknown' && source && checkedAt
      ? { state, source, checkedAt, lastActivityAt } : null,
  };
}

export function failedSessionObservation(session: ObservationTarget, reason: string): SessionObservation {
  return {
    bindingKey: bindingKey(session), cardVersion: session.cardVersion, sessionId: nativeSessionId(session),
    state: 'unknown', source: null, checkedAt: null, lastActivityAt: null, reason, lastConfirmed: null,
  };
}

/**
 * Keep a previous successful observation as history after a failed read.
 * A stale in-flight response cannot replace a newer binding's observation.
 * An authorization failure clears history instead of retaining revoked data.
 */
export function mergeSessionObservation(previous: SessionObservation | undefined,
  incoming: SessionObservation, currentSession: ObservationTarget | undefined,
  httpStatus?: number): SessionObservation | undefined {
  if (!currentSession) return undefined;
  const previousMatches = sessionObservationMatches(previous, currentSession);
  if (!sessionObservationMatches(incoming, currentSession)) return previousMatches ? previous : undefined;
  return {
    ...incoming,
    lastConfirmed: httpStatus === 401 || httpStatus === 403 ? null : incoming.lastConfirmed
      ?? (previousMatches ? previous?.lastConfirmed ?? null : null),
  };
}
