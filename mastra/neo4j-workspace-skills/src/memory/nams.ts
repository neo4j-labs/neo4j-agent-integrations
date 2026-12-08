import { makeClient, type NamsLogger } from '@neo4j-labs/nams-ai-provider';
import { namsConfig } from '../config';
import { NamsMemory } from './nams-memory';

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

let memory: NamsMemory | undefined;

export function namsMemory(): NamsMemory | undefined {
  const config = namsConfig();
  if (!config) return undefined;
  return (memory ??= new NamsMemory({ client: makeClient({ ...config, logger }), config: { ...config, logger } }));
}
