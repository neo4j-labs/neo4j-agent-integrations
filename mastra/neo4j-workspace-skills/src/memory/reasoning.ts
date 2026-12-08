import type { MemoryClient } from '@neo4j-labs/agent-memory';
import type { NamsConfig } from '@neo4j-labs/nams-ai-provider';

const DEFAULT_ENDPOINT = 'https://memory.neo4jlabs.com/v1';
const LIMITS = { task: 500, reasoning: 2000, result: 500, toolResult: 2000 };

export interface ModelStep {
  text?: string;
  reasoningText?: string;
  toolCalls?: { payload: { toolCallId: string; toolName: string; args?: unknown } }[];
  toolResults?: { payload: { toolCallId: string; result?: unknown; isError?: boolean } }[];
}

export interface TraceStep {
  reasoning: string;
  actionTaken: string;
  result: string;
  toolCalls: { toolName: string; args: Record<string, unknown>; result?: string; failed: boolean }[];
}

const cap = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
const asText = (value: unknown) => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''));
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function traceSteps(steps: ModelStep[]): TraceStep[] {
  return steps.flatMap((step) => {
    const results = new Map((step.toolResults ?? []).map(({ payload }) => [payload.toolCallId, payload]));
    const toolCalls = (step.toolCalls ?? []).map(({ payload }) => {
      const outcome = results.get(payload.toolCallId);
      return {
        toolName: payload.toolName,
        args: isRecord(payload.args) ? payload.args : { input: payload.args },
        result: outcome ? cap(asText(outcome.result), LIMITS.toolResult) : undefined,
        failed: outcome?.isError === true,
      };
    });
    const said = (step.reasoningText || step.text || '').trim();
    if (!said && !toolCalls.length) return [];
    const names = toolCalls.map((call) => call.toolName).join(', ');
    const result = toolCalls.length ? toolCalls.map((call) => `${call.toolName}: ${call.failed ? 'failed' : (call.result ?? '(no output)')}`).join('; ') : said;
    const called = toolCalls.map((call) => `${call.toolName} ${cap(asText(call.args), 300)}`).join('; ');
    return [{ reasoning: cap(said || called, LIMITS.reasoning), actionTaken: names || 'direct response', result: cap(result, LIMITS.result), toolCalls }];
  });
}

export interface TraceInput {
  client: MemoryClient;
  config: NamsConfig;
  conversationId: string;
  task: string;
  steps: ModelStep[];
}

export async function recordTrace({ client, config, conversationId, task, steps }: TraceInput) {
  const recorded = traceSteps(steps);
  if (!recorded.length) return;

  const post = async (path: string, body: unknown): Promise<{ id: string }> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' };
    if (config.workspaceId) headers['X-Workspace-Id'] = config.workspaceId;
    const res = await fetch(`${(config.endpoint ?? DEFAULT_ENDPOINT).replace(/\/$/, '')}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw Object.assign(new Error(`POST ${path} failed: ${await res.text()}`), { statusCode: res.status });
    return res.json();
  };

  const trace = await post('/reasoning/traces', { conversationId, task: cap(task, LIMITS.task), metadata: { source: 'mastra' } });
  for (const { toolCalls, ...step } of recorded) {
    const saved = await post('/reasoning/steps', { traceId: trace.id, ...step });
    for (const call of toolCalls) {
      await client.reasoning.recordToolCall(saved.id, call.toolName, call.args, { result: call.result, status: call.failed ? 'failure' : 'success' });
    }
  }
  await post(`/reasoning/traces/${trace.id}/complete`, { outcome: recorded.at(-1)?.result ?? '', success: !recorded.some((step) => step.toolCalls.some((call) => call.failed)) });
}
