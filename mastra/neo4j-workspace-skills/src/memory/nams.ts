import { makeClient, type NamsLogger } from '@neo4j-labs/nams-ai-provider';
import { namsConfig } from '../config';
import { ConversationDirectory } from './conversations';
import { NamsMemory } from './nams-memory';
import { createNamsProcessor, type NamsProcessor } from './processors';
import { createNamsTools } from './tools';

export const describeError = (error: unknown): string => {
  const { statusCode, responseBody, message } = (error ?? {}) as { statusCode?: number; responseBody?: { error?: string }; message?: string };
  return [statusCode, responseBody?.error ?? message ?? String(error)].filter(Boolean).join(' ');
};

const logger: NamsLogger = {
  warn: (message, error) => console.warn(`[nams] ${message}${error ? `: ${describeError(error)}` : ''}`),
  error: (message, error) => console.error(`[nams] ${message}${error ? `: ${describeError(error)}` : ''}`),
};

export const memoryEnabled = () => namsConfig() !== undefined;

export function getNamsClient() {
  const config = namsConfig();
  if (!config) throw new Error('NAMS memory is off: set NAMS_API_KEY (https://memory.neo4jlabs.com) and leave NAMS_MEMORY unset.');
  return makeClient({ ...config, logger });
}

type Shared = { client: ReturnType<typeof makeClient>; config: NonNullable<ReturnType<typeof namsConfig>> & { logger: NamsLogger }; directory: ConversationDirectory };

let shared: Shared | undefined;
let memory: NamsMemory | undefined;
let processor: NamsProcessor | undefined;
let tools: ReturnType<typeof createNamsTools> | undefined;

function parts(): Shared | undefined {
  const config = namsConfig();
  if (!config) return undefined;
  if (!shared) {
    const client = makeClient({ ...config, logger });
    shared = { client, config: { ...config, logger }, directory: new ConversationDirectory(client) };
  }
  return shared;
}

export function namsMemory(): NamsMemory | undefined {
  const on = parts();
  return on && (memory ??= new NamsMemory(on));
}

export function namsProcessor(): NamsProcessor | undefined {
  const on = parts();
  return on && (processor ??= createNamsProcessor(on));
}

export function namsTools(): ReturnType<typeof createNamsTools> | undefined {
  const on = parts();
  return on && (tools ??= createNamsTools(on));
}
