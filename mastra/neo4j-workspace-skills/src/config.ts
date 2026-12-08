import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

function findRoot(from = process.cwd()): string {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'skills', 'neo4j-cypher', 'SKILL.md'))) return dir;
    if (dirname(dir) === dir) throw new Error(`No skills/neo4j-cypher above ${from}`);
  }
}

export const projectRoot = findRoot();

const envFile = join(projectRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = (name: string) => process.env[name]?.trim() || undefined;

export const SANDBOXES = ['local', 'docker'] as const;
export type SandboxKind = (typeof SANDBOXES)[number];

export const modelId = () => env('OPENAI_MODEL') ?? 'gpt-5.6-luna';

export const neo4jSandboxEnv = (): Record<string, string> => ({
  NEO4J_HTTP_URL: env('NEO4J_HTTP_URL') ?? 'https://demo.neo4jlabs.com:7473',
  NEO4J_USERNAME: env('NEO4J_USERNAME') ?? 'companies',
  NEO4J_PASSWORD: env('NEO4J_PASSWORD') ?? 'companies',
  NEO4J_DATABASE: env('NEO4J_DATABASE') ?? 'companies',
});

export const dockerImage = () => env('SANDBOX_IMAGE') ?? 'node:22-slim';

export const namsConfig = () => {
  const apiKey = env('NAMS_API_KEY');
  if (!apiKey || env('NAMS_MEMORY') === 'off') return undefined;
  return { apiKey, endpoint: env('NAMS_ENDPOINT'), workspaceId: env('NAMS_WORKSPACE_ID') };
};

export const NAMS_MODES = ['memory', 'processors'] as const;
export type NamsMode = (typeof NAMS_MODES)[number];

export const namsMode = (): NamsMode => {
  const mode = env('NAMS_MODE') ?? 'memory';
  if (!NAMS_MODES.includes(mode as NamsMode)) throw new Error(`NAMS_MODE must be one of ${NAMS_MODES.join(', ')}`);
  return mode as NamsMode;
};

export const observationalMemory = () => {
  if (env('MASTRA_OM') !== 'on') return undefined;
  const messageTokens = Number(env('MASTRA_OM_TOKENS') ?? 30_000);
  if (!Number.isFinite(messageTokens) || messageTokens < 100) throw new Error('MASTRA_OM_TOKENS must be a number of tokens, 100 or more');
  return { messageTokens };
};

export const mastraMemoryFile = () => env('MASTRA_MEMORY_DB') ?? join(projectRoot, 'mastra-memory.db');

export const defaultUserId = () => env('NAMS_USER_ID') ?? 'mastra-demo-user';
