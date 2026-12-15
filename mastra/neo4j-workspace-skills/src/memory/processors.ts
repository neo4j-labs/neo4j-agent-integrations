import { parseMemoryRequestContext, type MastraDBMessage } from '@mastra/core/memory';
import type { ProcessInputArgs, ProcessOutputResultArgs } from '@mastra/core/processors';
import { MASTRA_RESOURCE_ID_KEY, MASTRA_THREAD_ID_KEY, type RequestContext } from '@mastra/core/request-context';
import type { MemoryClient } from '@neo4j-labs/agent-memory';
import { getLogger, retrieveMemories, type MemoryHit, type NamsConfig } from '@neo4j-labs/nams-ai-provider';
import { ConversationDirectory, type Conversation } from './conversations';
import { recordTrace } from './reasoning';

type NamsMessage = Conversation['messages'][number];
type Turn = { conversationId: string; userText: string };

export const LAST_MESSAGES = 20;
const MAX_MEMORIES = 6;

export interface NamsProcessorOptions {
  client: MemoryClient;
  config: NamsConfig;
  directory?: ConversationDirectory;
  history?: boolean;
  drafts?: Map<string, { title?: string }>;
  retrieve?: typeof retrieveMemories;
  trace?: typeof recordTrace;
}

export const textOf = (message: MastraDBMessage) =>
  message.content.parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('')
    .trim();

export const isUserTurn = (m: MastraDBMessage) => m.role === 'user' || (m.role === 'signal' && m.type === 'user');

const lastUserText = (messages: MastraDBMessage[]) => {
  const last = [...messages].reverse().find(isUserTurn);
  return last ? textOf(last) : '';
};

export const formatMemories = (memories: MemoryHit[]) =>
  'Long-term memory about this user, recalled from Neo4j Agent Memory (use it to personalise your answer):\n' +
  memories.map((m, i) => `${i + 1}. [${m.source}] ${m.content}`).join('\n') +
  (memories.some((m) => m.source === 'graph') ? '\nA [graph] line is a stored relationship, written (subject)-[RELATIONSHIP]->(object).' : '');

export const toMessage = (m: NamsMessage, thread: { id: string; resourceId: string }): MastraDBMessage => ({
  id: m.id,
  role: m.role === 'system' ? 'assistant' : m.role,
  createdAt: new Date(m.timestamp || Date.now()),
  threadId: thread.id,
  resourceId: thread.resourceId,
  content: { format: 2, parts: [{ type: 'text', text: m.content }], content: m.content },
});

export function turnScope(requestContext?: RequestContext) {
  const memory = parseMemoryRequestContext(requestContext);
  const threadId = memory?.thread?.id ?? requestContext?.get(MASTRA_THREAD_ID_KEY);
  const userId = memory?.resourceId ?? requestContext?.get(MASTRA_RESOURCE_ID_KEY);
  if (typeof threadId !== 'string' || typeof userId !== 'string' || !threadId || !userId) return undefined;
  return { threadId, userId, readOnly: memory?.memoryConfig?.readOnly === true };
}

export function createNamsProcessor({
  client,
  config,
  directory = new ConversationDirectory(client),
  history = false,
  drafts,
  retrieve = retrieveMemories,
  trace = recordTrace,
}: NamsProcessorOptions) {
  const writing = new Set<Promise<void>>();
  const log = () => getLogger(client);

  return {
    id: 'nams-memory',
    name: 'NAMS memory',
    directory,

    async processInput({ messages, messageList, requestContext, state }: ProcessInputArgs) {
      const userText = lastUserText(messages);
      const scope = turnScope(requestContext);
      if (!userText || !scope) return messageList;
      const { threadId, userId } = scope;
      try {
        const draft = drafts?.get(threadId);
        const { conversationId, isNew } = await directory.open(threadId, userId, draft?.title || userText, { skipLookup: draft !== undefined });
        drafts?.delete(threadId);
        state.turn = { conversationId, userText } satisfies Turn;

        const [earlier, memories] = await Promise.all([
          history && !isNew ? client.shortTerm.getConversation(conversationId, { limit: LAST_MESSAGES }).then((c) => c.messages) : [],
          retrieve(client, { userId }, conversationId, userText, MAX_MEMORIES, config),
        ]);
        if (earlier.length) messageList.add(earlier.map((m) => toMessage(m, { id: threadId, resourceId: userId })), 'memory');
        if (memories.length) messageList.addSystem(formatMemories(memories), 'memory');
      } catch (error) {
        log().warn('recall failed, answering without memory', error);
      }
      return messageList;
    },

    async processOutputResult({ messageList, requestContext, state, result }: ProcessOutputResultArgs) {
      const turn = state.turn as Turn | undefined;
      if (!turn || turnScope(requestContext)?.readOnly) return messageList;
      const answer = result.steps.at(-1)?.text || result.text;
      try {
        await client.shortTerm.addMessage(turn.conversationId, 'user', turn.userText);
        if (answer) await client.shortTerm.addMessage(turn.conversationId, 'assistant', answer);
      } catch (error) {
        log().error('saving the turn failed', error);
        return messageList;
      }
      const pending: Promise<void> = trace({ client, config, conversationId: turn.conversationId, task: turn.userText, steps: result.steps })
        .catch((error) => log().warn('saving the reasoning trace failed', error))
        .finally(() => writing.delete(pending));
      writing.add(pending);
      return messageList;
    },

    async settled() {
      await Promise.all(writing);
    },
  };
}

export type NamsProcessor = ReturnType<typeof createNamsProcessor>;
