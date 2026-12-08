import { openai } from '@ai-sdk/openai';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { mastraMemoryFile, modelId, observationalMemory } from '../config';

let memory: Memory | undefined;

export function mastraMemory(): Memory {
  const om = observationalMemory();
  return (memory ??= new Memory({
    storage: new LibSQLStore({ id: 'mastra-memory', url: `file:${mastraMemoryFile()}` }),
    options: {
      lastMessages: 20,
      ...(om ? { observationalMemory: { model: openai(modelId()), observation: { messageTokens: om.messageTokens } } } : {}),
    },
  }));
}
