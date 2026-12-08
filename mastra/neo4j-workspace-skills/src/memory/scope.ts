import { randomUUID } from 'node:crypto';
import { MASTRA_RESOURCE_ID_KEY, MASTRA_THREAD_ID_KEY, type RequestContext } from '@mastra/core/request-context';

export function scopeContext(context: RequestContext, { userId, threadId = randomUUID() }: { userId: string; threadId?: string }) {
  context.set(MASTRA_RESOURCE_ID_KEY, userId);
  context.set(MASTRA_THREAD_ID_KEY, threadId);
  return context;
}
