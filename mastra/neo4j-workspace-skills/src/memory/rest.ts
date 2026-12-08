import type { NamsConfig } from '@neo4j-labs/nams-ai-provider';

const DEFAULT_ENDPOINT = 'https://memory.neo4jlabs.com/v1';

export type RestConfig = Pick<NamsConfig, 'apiKey' | 'endpoint' | 'workspaceId'>;

export async function namsRequest<T = any>(config: RestConfig, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<{ status: number; ok: boolean; body: T }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' };
  if (config.workspaceId) headers['X-Workspace-Id'] = config.workspaceId;
  const res = await fetch(`${(config.endpoint ?? DEFAULT_ENDPOINT).replace(/\/$/, '')}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, ok: res.ok, body: (await res.json().catch(() => ({}))) as T };
}

export async function namsCall<T = any>(config: RestConfig, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
  const res = await namsRequest<T>(config, method, path, body);
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} failed: ${JSON.stringify(res.body)}`), { statusCode: res.status, responseBody: res.body });
  return res.body;
}
