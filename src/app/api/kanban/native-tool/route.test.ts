import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';
import { createCard, findCardById, updateCard } from '../../../../lib/kanban/file-store';
import { AIRLOCK_TODO_NATIVE_IDENTITY_HEADER as HEADER } from '../../../../lib/auth/airlock-native-identity';

const pair = generateKeyPairSync('ed25519');
let root: string;
let grant: { status: number; write: boolean };
let accessCalls: number;
function request(body: Record<string, unknown>, userId = 'fixture-owner', options: { path?: string; method?: string; expired?: boolean } = {}) {
  const raw = JSON.stringify(body), method = options.method ?? 'POST';
  const target = options.path ?? '/api/kanban/native-tool';
  const now = Date.now() - (options.expired ? 180000 : 0);
  const payload = Buffer.from(JSON.stringify({ v: 1, userId, method, path: target,
    bodySha256: createHash('sha256').update(raw).digest('base64url'),
    project: body.operation === 'list' ? body.project : '', issuedAtMs: now, expiresAtMs: now + 120000 }));
  const token = payload.toString('base64url') + '.' + sign(null,
    Buffer.concat([Buffer.from('airlock-todo-native-identity-v1\n'), payload]), pair.privateKey).toString('base64url');
  return new Request('https://todo.example' + target, { method, body: raw,
    headers: { 'content-type': 'application/json', [HEADER]: token } });
}
function card(project = 'Fixture project', owner = 'nikita') {
  return createCard('Synthetic fixture', 'Fixture only', 'todo', 'medium', [], project, [], root, undefined, { owner });
}
function closeInput(id: string, expectedVersion = 1, operationId = 'fixture-operation-0001') {
  return { operation: 'close', cardId: id, expectedVersion, operationId };
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-todo-test-'));
  vi.stubEnv('TASKS_DIR', root);
  vi.stubEnv('KANBAN_SCOPE_ROOT', '');
  vi.stubEnv('AIRLOCK_TODO_NATIVE_IDENTITY_PUBLIC_KEY', pair.publicKey.export({ type: 'spki', format: 'pem' }).toString());
  vi.stubEnv('EXMANAGER_TODO_PROJECT_SCOPE_URL', 'https://scope.example/internal/todo/project-scope');
  vi.stubEnv('KANBAN_AIRLOCK_ACCOUNT_MAP', JSON.stringify({ 'fixture-owner': 'nikita', 'fixture-other': 'oleg' }));
  grant = { status: 200, write: true }; accessCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    accessCalls++;
    const project = JSON.parse(String(init.body)).project;
    return Response.json(grant.status === 200 ? { project, team: 'fixture-team', readAllowed: true, writeAllowed: grant.write } : {},
      { status: grant.status });
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(root, { recursive: true, force: true }); });

describe('signed native tools with isolated durable fixture store', () => {
  it('closes own card and recovers exact receipt without a second write, rechecking grants', async () => {
    const before = card();
    const body = closeInput(before.id);
    const first = await POST(request(body));
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ status: 'applied', card: { column: 'done', version: 2 },
      receipt: { type: 'native_user_command', actor: 'nikita', userId: 'fixture-owner', operationId: body.operationId, expectedVersion: 1 } });
    const again = await POST(request(body));
    expect(await again.json()).toMatchObject({ status: 'already_applied', card: { version: 2 } });
    expect(accessCalls).toBe(2);
    grant.status = 403;
    expect((await POST(request(body))).status).toBe(404);
    expect(findCardById(before.id, root)?.version).toBe(2);
  });
  it('keeps the existing owner exception for own review card without foreign reviewers', async () => {
    const before = card();
    updateCard(before.id, { column: 'review', needsReview: true, requiresApprovalFrom: ['nikita'] }, 1, root);
    const result = await POST(request(closeInput(before.id, 2)));
    expect(result.status).toBe(200);
    const saved = findCardById(before.id, root)!;
    expect(saved).toMatchObject({ column: 'done', needsReview: false, requiresApprovalFrom: [] });
    expect(saved.completionEvidence?.at(-1)).toMatchObject({ type: 'native_user_command', origin: 'mcp' });
  });
  it('rejects foreign owner, foreign reviewer, stale version and read-only grants without writes', async () => {
    const foreign = card('Fixture project', 'oleg');
    expect((await POST(request(closeInput(foreign.id)))).status).toBe(403);
    const review = card();
    updateCard(review.id, { column: 'review', needsReview: true, requiresApprovalFrom: ['oleg'] }, 1, root);
    expect((await POST(request(closeInput(review.id, 2)))).status).toBe(409);
    const own = card();
    expect((await POST(request(closeInput(own.id, 5)))).status).toBe(409);
    grant.write = false;
    expect((await POST(request(closeInput(own.id)))).status).toBe(403);
    expect(findCardById(own.id, root)?.version).toBe(1);
    expect(findCardById(review.id, root)?.column).toBe('review');
  });
  it('permits another mapped owner on own unreviewed card but does not add review override', async () => {
    const own = card('Fixture project', 'oleg');
    expect((await POST(request(closeInput(own.id), 'fixture-other'))).status).toBe(200);
    const review = card('Fixture project', 'oleg');
    updateCard(review.id, { column: 'review', needsReview: true }, 1, root);
    expect((await POST(request(closeInput(review.id, 2, 'fixture-operation-0002'), 'fixture-other'))).status).toBe(409);
  });
  it('rejects operation ID reuse with different card/version and rechecks mapped owner on recovery', async () => {
    const one = card(), two = card();
    await POST(request(closeInput(one.id)));
    expect((await POST(request(closeInput(two.id)))).status).toBe(409);
    expect((await POST(request(closeInput(one.id, 2)))).status).toBe(409);
    vi.stubEnv('KANBAN_AIRLOCK_ACCOUNT_MAP', '{}');
    expect((await POST(request(closeInput(one.id)))).status).toBe(403);
    expect(findCardById(two.id, root)?.version).toBe(1);
  });
  it('requires native signature; cookies, bearer, fields, tampering and expired signatures cannot substitute', async () => {
    const own = card(), body = closeInput(own.id);
    const absent = new Request('https://todo.example/api/kanban/native-tool', { method: 'POST',
      headers: { authorization: 'Bearer fixture', cookie: 'kanban_session=fixture' }, body: JSON.stringify(body) });
    expect((await POST(absent)).status).toBe(403);
    expect((await POST(request(body, 'fixture-owner', { expired: true }))).status).toBe(403);
    const signed = request(body);
    const tampered = new Request(signed.url, { method: 'POST', headers: signed.headers, body: JSON.stringify({ ...body, expectedVersion: 2 }) });
    expect((await POST(tampered)).status).toBe(403);
    expect((await POST(request({ ...body, ownerCommandConfirmed: true }))).status).toBe(400);
    expect((await POST(request({ operation: 'close', cardId: own.id }))).status).toBe(400);
    expect(findCardById(own.id, root)?.version).toBe(1);
  });
  it('reads with project ACL and paginates only exact allowed project', async () => {
    const one = card(), two = card(); card('Other fixture project');
    expect((await POST(request({ operation: 'read', cardId: one.id }))).status).toBe(200);
    const first = await (await POST(request({ operation: 'list', project: 'Fixture project', limit: 1 }))).json();
    expect(first.cards).toHaveLength(1); expect(first.nextCursor).toBeTruthy();
    const second = await (await POST(request({ operation: 'list', project: 'Fixture project', limit: 1, cursor: first.nextCursor }))).json();
    expect(second.cards).toHaveLength(1); expect(second.nextCursor).toBeNull();
    expect(new Set([first.cards[0].id, second.cards[0].id])).toEqual(new Set([one.id, two.id]));
    expect((await POST(request({ operation: 'list', project: 'Fixture project', limit: 51 }))).status).toBe(400);
    grant.status = 403;
    expect((await POST(request({ operation: 'read', cardId: one.id }))).status).toBe(404);
    expect((await POST(request({ operation: 'list', project: 'Fixture project' }))).status).toBe(404);
  });
  it('fails closed on project service unavailability without attempting close', async () => {
    const own = card();
    grant.status = 500;
    const result = await POST(request(closeInput(own.id)));
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ status: 'unavailable' });
    expect(findCardById(own.id, root)?.version).toBe(1);
  });
});
