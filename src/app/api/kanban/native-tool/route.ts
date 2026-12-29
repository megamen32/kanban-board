import { nativeProjectAccessContextFromRequest } from '../../../../lib/auth/request';
import { airlockRelayConfig } from '../../../../lib/auth/airlock-relay';
import { tasksDirForScope } from '../../../../lib/auth/data-scope';
import { closeNativeCard, findCardById, getAllCards } from '../../../../lib/kanban/file-store';

export const runtime = 'nodejs';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Input = { operation: 'read' | 'list' | 'close'; cardId?: string; project?: string;
  limit?: number; cursor?: string; expectedVersion?: number; operationId?: string };

function parseInput(value: unknown): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('native_input_invalid');
  const body = value as Record<string, unknown>;
  const keys = body.operation === 'read' ? ['operation', 'cardId']
    : body.operation === 'list' ? ['operation', 'project', 'limit', 'cursor']
    : body.operation === 'close' ? ['operation', 'cardId', 'expectedVersion', 'operationId'] : [];
  if (!keys.length || Object.keys(body).some(key => !keys.includes(key))) throw new Error('native_input_invalid');
  if (body.operation === 'list') {
    if (typeof body.project !== 'string' || !body.project.trim() || body.project !== body.project.trim()
      || body.project.length > 512 || (body.limit !== undefined && (!Number.isSafeInteger(body.limit)
        || (body.limit as number) < 1 || (body.limit as number) > 50))
      || (body.cursor !== undefined && (typeof body.cursor !== 'string' || (body.cursor !== '' && !UUID.test(body.cursor))))) {
      throw new Error('native_input_invalid');
    }
  } else {
    if (typeof body.cardId !== 'string' || !UUID.test(body.cardId)) throw new Error('native_input_invalid');
    if (body.operation === 'close' && (!Number.isSafeInteger(body.expectedVersion) || (body.expectedVersion as number) < 1
      || typeof body.operationId !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(body.operationId))) {
      throw new Error('native_input_invalid');
    }
  }
  return body as Input;
}

function reply(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

/** No cookie, manager capability or shared MCP credential is a fallback here. */
export async function POST(request: Request): Promise<Response> {
  let mutationStarted = false;
  try {
    if (new URL(request.url).search) return reply({ error: 'native_input_invalid' }, 400);
    const context = await nativeProjectAccessContextFromRequest(request);
    if (!context) return reply({ error: 'native_identity_required' }, 403);
    const raw = await request.text();
    if (Buffer.byteLength(raw) > 8192) return reply({ error: 'native_input_invalid' }, 400);
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return reply({ error: 'native_input_invalid' }, 400); }
    const input = parseInput(value);
    const tasksDir = tasksDirForScope('work');
    if (input.operation === 'list') {
      await context.forProject(input.project!);
      const cards = getAllCards(tasksDir).filter(card => card.project === input.project)
        .sort((a, b) => a.id.localeCompare(b.id))
        .filter(card => !input.cursor || card.id.localeCompare(input.cursor) > 0);
      const page = cards.slice(0, input.limit ?? 20);
      return reply({ cards: page, nextCursor: cards.length > page.length ? page.at(-1)!.id : null });
    }
    const card = findCardById(input.cardId!, tasksDir);
    if (!card) return reply({ error: 'not_found' }, 404);
    const access = await context.forProject(card.project);
    if (input.operation === 'read') return reply({ card });
    if (!access.writeAllowed) return reply({ error: 'native_write_denied' }, 403);
    const actor = airlockRelayConfig().accountMap[context.userId.toLowerCase()];
    if (!actor || card.owner !== actor) return reply({ error: 'native_owner_required' }, 403);
    mutationStarted = true;
    return reply(closeNativeCard({ cardId: card.id, project: card.project, actor,
      userId: context.userId, expectedVersion: input.expectedVersion!, operationId: input.operationId! }, tasksDir));
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    if (['native_input_invalid', 'native_project_hint_invalid'].includes(reason)) return reply({ error: reason }, 400);
    if (reason === 'native_identity_invalid' || reason === 'native_owner_required') return reply({ error: reason }, 403);
    if (reason === 'native_project_access_denied') return reply({ error: 'not_found' }, 404);
    if (['native_card_changed', 'native_operation_conflict', 'native_version_conflict',
      'native_already_done_without_receipt', 'native_completion_requires_review'].includes(reason)) {
      return reply({ error: reason }, 409);
    }
    // A write can have reached durable rename before an I/O error. Never claim
    // failure or replay it; same operation ID plus fresh authorization reconciles.
    return reply({ status: mutationStarted ? 'unknown' : 'unavailable',
      error: mutationStarted ? 'native_completion_unknown' : 'native_access_unavailable' }, 503);
  }
}
