import { namsConfig } from '../config';
import { describeError, getNamsClient } from './nams';

const DEFAULT_ENDPOINT = 'https://memory.neo4jlabs.com/v1';

export type NamsHealth =
  | { ok: true; detail: string }
  | { ok: false; reason: 'off' | 'unreachable' | 'auth' | 'database' | 'stalled'; detail: string };

async function get(path: string) {
  const { apiKey, endpoint, workspaceId } = namsConfig()!;
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
  const res = await fetch(`${(endpoint ?? DEFAULT_ENDPOINT).replace(/\/$/, '')}${path}`, { headers, signal: AbortSignal.timeout(20_000) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

export function extractionStates(body: unknown): { status: string; attempts?: number }[] {
  const found: { status: string; attempts?: number }[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.status === 'string') found.push({ status: o.status, attempts: typeof o.attempts === 'number' ? o.attempts : undefined });
      Object.values(o).forEach(walk);
    }
  };
  walk(body);
  return found;
}

export const isStalled = (states: { status: string; attempts?: number }[]) =>
  states.length > 0 && states.every((s) => s.status === 'pending' && !s.attempts);

export function failure(error: unknown): Extract<NamsHealth, { ok: false }> {
  const { statusCode, responseBody } = (error ?? {}) as { statusCode?: number; responseBody?: { error?: string; message?: string; workspaceId?: string } };
  if (statusCode === 401 || statusCode === 403) return { ok: false, reason: 'auth', detail: `NAMS rejected the key (${describeError(error)})` };
  if (statusCode === 424 || responseBody?.error === 'external_database_error') {
    return { ok: false, reason: 'database', detail: `workspace ${responseBody?.workspaceId ?? '?'}: ${responseBody?.message ?? describeError(error)}` };
  }
  return { ok: false, reason: 'unreachable', detail: describeError(error) };
}

async function refusal(): Promise<string | undefined> {
  const { status, body } = await get('/conversations?userId=nams-health-probe&limit=1').catch(() => ({ status: 0, body: {} }));
  if (typeof body?.error !== 'string') return undefined;
  const hint = namsConfig()?.workspaceId ? '; NAMS_WORKSPACE_ID must be the key\'s own workspace, or blank' : '';
  return `${status} ${body.error}${hint}`;
}

export async function checkNams({ waitMs = 45_000, pollMs = 3_000 } = {}): Promise<NamsHealth> {
  if (!namsConfig()) return { ok: false, reason: 'off', detail: 'NAMS_API_KEY is not set, or NAMS_MEMORY=off' };
  const client = getNamsClient();
  let conversationId: string | undefined;
  try {
    conversationId = (await client.shortTerm.createConversation({ userId: 'nams-health-probe' })).id;
    await client.shortTerm.addMessage(conversationId, 'user', 'Health probe: Acme Corp is based in Berlin.');
    const deadline = Date.now() + waitMs;
    let states: { status: string; attempts?: number }[] = [];
    while (Date.now() < deadline) {
      states = extractionStates((await get(`/conversations/${conversationId}/extraction-status`)).body);
      if (states.length && !isStalled(states)) return { ok: true, detail: `extraction worker active (${states.map((s) => s.status).join(', ')})` };
      await new Promise((r) => setTimeout(r, pollMs));
    }
    return { ok: false, reason: 'stalled', detail: `probe still pending after ${waitMs / 1000}s: ${JSON.stringify(states)}` };
  } catch (error) {
    const health = failure(error);
    if (health.reason === 'auth') health.detail = (await refusal()) ?? health.detail;
    return health;
  } finally {
    if (conversationId) await client.shortTerm.deleteConversation(conversationId).catch(() => {});
  }
}
