import { describe, expect, it } from 'vitest';
import {
  failedSessionObservation, mergeSessionObservation, sessionObservation, sessionObservationMatches,
} from './session-observation';

const session = {
  cardId: 'qa-card', cardVersion: 7, project: 'Synthetic QA', operationId: 'qa-operation-0001',
  sessionId: 'ses_qa_existing', harness: 'opencode', machine: 'roomhacker-server-88',
};
const checkedAt = '2026-11-24T01:00:00.000Z';
const lastActivityAt = '2026-11-24T00:59:50.000Z';
const body = (overrides: Record<string, unknown> = {}) => ({
  cardId: session.cardId, cardVersion: session.cardVersion, operationId: session.operationId,
  sessionId: session.sessionId, state: 'running', source: 'agent-herder:agent_info',
  checkedAt, lastActivityAt, reason: null, ...overrides,
});
const confirmed = () => sessionObservation(body(), session)!;

describe('exact-session observation history', () => {
  it('preserves the original provider observation as history after a failed refresh', () => {
    const previous = confirmed();
    const failed = failedSessionObservation(session, 'Состояние не получено. HTTP 503.');
    const result = mergeSessionObservation(previous, failed, session, 503)!;

    expect(result.state).toBe('unknown');
    expect(result.source).toBeNull();
    expect(result.checkedAt).toBeNull();
    expect(result.lastActivityAt).toBeNull();
    expect(result.lastConfirmed).toEqual({
      state: 'running', source: 'agent-herder:agent_info', checkedAt, lastActivityAt,
    });
    expect(result.reason).toContain('503');
    expect(previous.state).toBe('running');
  });

  it('keeps that same confirmation across timeouts and repeated failures without refreshing its time', () => {
    const first = mergeSessionObservation(confirmed(), failedSessionObservation(session, 'timeout'), session)!;
    const second = mergeSessionObservation(first, failedSessionObservation(session, 'unavailable'), session)!;
    expect(second.state).toBe('unknown');
    expect(second.checkedAt).toBeNull();
    expect(second.lastConfirmed).toEqual(first.lastConfirmed);
    expect(second.lastConfirmed?.checkedAt).toBe(checkedAt);
  });

  it('replaces history when a later exact read confirms recovery', () => {
    const failed = mergeSessionObservation(confirmed(), failedSessionObservation(session, 'timeout'), session)!;
    const recoveredAt = '2026-11-24T01:02:00.000Z';
    const recovered = sessionObservation(body({ state: 'idle', checkedAt: recoveredAt }), session)!;
    const result = mergeSessionObservation(failed, recovered, session, 200)!;
    expect(result.state).toBe('idle');
    expect(result.checkedAt).toBe(recoveredAt);
    expect(result.lastConfirmed?.state).toBe('idle');
    expect(result.lastConfirmed?.checkedAt).toBe(recoveredAt);
  });

  it('keeps a provider-reported unknown state separate from a previous confirmation', () => {
    const unknown = sessionObservation(body({ state: 'unknown', reason: 'status_unknown' }), session)!;
    const result = mergeSessionObservation(confirmed(), unknown, session, 200)!;
    expect(result.state).toBe('unknown');
    expect(result.lastConfirmed?.state).toBe('running');
    expect(unknown.lastConfirmed).toBeNull();
  });

  it('does not invent history when the first request fails', () => {
    const result = mergeSessionObservation(undefined, failedSessionObservation(session, 'unavailable'), session)!;
    expect(result.state).toBe('unknown');
    expect(result.lastConfirmed).toBeNull();
  });

  it.each([401, 403])('clears retained confirmation after HTTP %s', status => {
    const result = mergeSessionObservation(confirmed(), failedSessionObservation(session, 'access unavailable'), session, status)!;
    expect(result.state).toBe('unknown');
    expect(result.lastConfirmed).toBeNull();
    const laterFailure = mergeSessionObservation(result, failedSessionObservation(session, 'timeout'), session)!;
    expect(laterFailure.lastConfirmed).toBeNull();
  });

  it.each([
    { cardId: 'another-card' }, { cardVersion: 8 }, { project: 'Another project' },
    { operationId: 'another-operation' }, { sessionId: 'ses_other' },
    { harness: 'codex' }, { machine: 'roomhacker-server-100' },
  ])('does not retain history across a binding change: %j', change => {
    const target = { ...session, ...change };
    const result = mergeSessionObservation(confirmed(), failedSessionObservation(target, 'unavailable'), target)!;
    expect(result.state).toBe('unknown');
    expect(result.lastConfirmed).toBeNull();
    expect(sessionObservationMatches(confirmed(), target)).toBe(false);
  });

  it('ignores a response from an old binding after a newer binding was checked', () => {
    const target = { ...session, cardVersion: 8 };
    const newer = sessionObservation(body({ cardVersion: 8, state: 'idle' }), target)!;
    expect(mergeSessionObservation(newer, confirmed(), target)).toBe(newer);
    expect(mergeSessionObservation(undefined, confirmed(), target)).toBeUndefined();
  });

  it.each([401, 403, 503, undefined])('removes observations when the authorized target disappeared before a response (%s)', status => {
    expect(mergeSessionObservation(confirmed(), failedSessionObservation(session, 'unavailable'), undefined, status)).toBeUndefined();
  });

  it.each([
    { cardId: 'foreign' }, { operationId: 'foreign' }, { sessionId: 'foreign' },
    { cardVersion: 6 }, { cardVersion: 8 }, { cardVersion: -1 },
    { state: 'done' }, { source: null }, { checkedAt: null }, { checkedAt: 'invalid' },
  ])('rejects mismatched or unverified responses: %j', change => {
    expect(sessionObservation(body(change), session)).toBeNull();
  });

  it('does not trust an injected lastConfirmed object from the provider response', () => {
    const unknown = sessionObservation(body({
      state: 'unknown', source: null, checkedAt: null, lastConfirmed: confirmed().lastConfirmed,
    }), session)!;
    expect(unknown.lastConfirmed).toBeNull();
    expect(unknown.lastActivityAt).toBeNull();
  });
});
