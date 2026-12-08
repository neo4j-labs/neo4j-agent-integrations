import { MastraMemory, parseMemoryRequestContext, type MastraDBMessage, type MessageDeleteInput, type StorageThreadType } from '@mastra/core/memory';
import type { ProcessInputArgs, ProcessOutputResultArgs } from '@mastra/core/processors';
import type { StorageListMessagesInput, StorageListThreadsInput } from '@mastra/core/storage';
import type { MemoryClient } from '@neo4j-labs/agent-memory';
import { getLogger, retrieveMemories, type MemoryHit, type NamsConfig } from '@neo4j-labs/nams-ai-provider';
import { recordTrace } from './reasoning';

type Conversation = Awaited<ReturnType<MemoryClient['shortTerm']['createConversation']>>;
type NamsMessage = Conversation['messages'][number];
type Turn = { conversationId: string; userText: string };

export const THREAD_KEY = 'mastraThreadId';
const LAST_MESSAGES = 20;
const MAX_MEMORIES = 6;
const MAX_LISTED = 100;
const MAX_THREAD_MESSAGES = 500;

export interface NamsMemoryOptions {
  client: MemoryClient;
  config: NamsConfig;
  retrieve?: typeof retrieveMemories;
  trace?: typeof recordTrace;
}

const isMissing = (error: unknown) => (error as { statusCode?: number })?.statusCode === 404;

const textOf = (message: MastraDBMessage) =>
  message.content.parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('')
    .trim();

const isUserTurn = (m: MastraDBMessage) => m.role === 'user' || (m.role === 'signal' && m.type === 'user');

const lastUserText = (messages: MastraDBMessage[]) => {
  const last = [...messages].reverse().find(isUserTurn);
  return last ? textOf(last) : '';
};

export const formatMemories = (memories: MemoryHit[]) =>
  'Long-term memory about this user, recalled from Neo4j Agent Memory (use it to personalise your answer):\n' +
  memories.map((m, i) => `${i + 1}. [${m.source}] ${m.content}`).join('\n') +
  (memories.some((m) => m.source === 'graph') ? '\nA [graph] line is a stored relationship, written (subject)-[RELATIONSHIP]->(object).' : '');

const toThread = (c: Conversation): StorageThreadType => ({
  id: typeof c.metadata?.[THREAD_KEY] === 'string' ? (c.metadata[THREAD_KEY] as string) : c.id,
  title: (typeof c.metadata?.title === 'string' && c.metadata.title) || c.title || '',
  resourceId: c.userId ?? '',
  createdAt: new Date(c.createdAt || Date.now()),
  updatedAt: new Date(c.updatedAt || c.createdAt || Date.now()),
  metadata: c.metadata,
});

const toMessage = (m: NamsMessage, thread: Pick<StorageThreadType, 'id' | 'resourceId'>): MastraDBMessage => ({
  id: m.id,
  role: m.role === 'system' ? 'assistant' : m.role,
  createdAt: new Date(m.timestamp || Date.now()),
  threadId: thread.id,
  resourceId: thread.resourceId,
  content: { format: 2, parts: [{ type: 'text', text: m.content }], content: m.content },
});

function paginate<T>(items: T[], page = 0, perPage: number | false = 100) {
  const slice = perPage === false ? items : items.slice(page * perPage, (page + 1) * perPage);
  return { slice, total: items.length, page, perPage, hasMore: perPage !== false && (page + 1) * perPage < items.length };
}

export class NamsMemory extends MastraMemory {
  readonly #client: MemoryClient;
  readonly #config: NamsConfig;
  readonly #retrieve: typeof retrieveMemories;
  readonly #trace: typeof recordTrace;
  readonly #writing = new Set<Promise<void>>();
  readonly #conversations = new Map<string, string>();
  readonly #pending = new Map<string, StorageThreadType>();

  readonly #processor = {
    id: 'nams-memory',
    name: 'NAMS memory',
    processInput: (args: ProcessInputArgs) => this.#recall(args),
    processOutputResult: (args: ProcessOutputResultArgs) => this.#save(args),
  };

  constructor({ client, config, retrieve = retrieveMemories, trace = recordTrace }: NamsMemoryOptions) {
    super({ name: 'nams', options: { lastMessages: LAST_MESSAGES, semanticRecall: false, workingMemory: { enabled: false } } });
    this.#client = client;
    this.#config = config;
    this.#retrieve = retrieve;
    this.#trace = trace;
  }

  get #log() {
    return getLogger(this.#client);
  }

  #remember(conversation: Conversation) {
    const thread = toThread(conversation);
    this.#conversations.set(thread.id, conversation.id);
    this.#pending.delete(thread.id);
    return thread;
  }

  async #find(threadId: string, userId?: string): Promise<Conversation | null> {
    const { shortTerm } = this.#client;
    const direct = await shortTerm.getConversationMetadata(this.#conversations.get(threadId) ?? threadId).catch((error) => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (direct) return direct;
    const listed = await shortTerm.listConversations({ ...(userId ? { userId } : {}), limit: MAX_LISTED });
    return listed.find((c) => c.metadata?.[THREAD_KEY] === threadId) ?? null;
  }

  async #open(threadId: string, userId: string | undefined, firstText: string): Promise<{ conversationId: string; isNew: boolean }> {
    const pending = this.#pending.get(threadId);
    const existing = pending ? null : await this.#find(threadId, userId);
    if (existing) {
      this.#remember(existing);
      return { conversationId: existing.id, isNew: false };
    }
    if (!userId) throw new Error(`Thread ${threadId} has no resource, so NAMS has no user to keep it under`);
    const title = pending?.title || firstText.replace(/\s+/g, ' ').slice(0, 60);
    const created = await this.#client.shortTerm.createConversation({ userId, metadata: { [THREAD_KEY]: threadId, title } });
    this.#conversations.set(threadId, created.id);
    this.#pending.delete(threadId);
    return { conversationId: created.id, isNew: true };
  }

  async #recall({ messages, messageList, requestContext, state }: ProcessInputArgs) {
    const userText = lastUserText(messages);
    const { thread, resourceId: userId } = parseMemoryRequestContext(requestContext) ?? {};
    if (!userText || !thread || !userId) return messageList;
    try {
      const { conversationId, isNew } = await this.#open(thread.id, userId, userText);
      state.turn = { conversationId, userText } satisfies Turn;

      const [history, memories] = await Promise.all([
        isNew ? [] : this.#client.shortTerm.getConversation(conversationId, { limit: LAST_MESSAGES }).then((c) => c.messages),
        this.#retrieve(this.#client, { userId }, conversationId, userText, MAX_MEMORIES, this.#config),
      ]);
      if (history.length) messageList.add(history.map((m) => toMessage(m, { id: thread.id, resourceId: userId })), 'memory');
      if (memories.length) messageList.addSystem(formatMemories(memories), 'memory');
    } catch (error) {
      this.#log.warn('recall failed, answering without memory', error);
    }
    return messageList;
  }

  async #save({ messageList, requestContext, state, result }: ProcessOutputResultArgs) {
    const turn = state.turn as Turn | undefined;
    if (!turn || parseMemoryRequestContext(requestContext)?.memoryConfig?.readOnly) return messageList;
    const answer = result.steps.at(-1)?.text || result.text;
    try {
      await this.#client.shortTerm.addMessage(turn.conversationId, 'user', turn.userText);
      if (answer) await this.#client.shortTerm.addMessage(turn.conversationId, 'assistant', answer);
    } catch (error) {
      this.#log.error('saving the turn failed', error);
      return messageList;
    }
    const writing = this.#trace({ client: this.#client, config: this.#config, conversationId: turn.conversationId, task: turn.userText, steps: result.steps })
      .catch((error) => this.#log.warn('saving the reasoning trace failed', error))
      .finally(() => this.#writing.delete(writing));
    this.#writing.add(writing);
    return messageList;
  }

  async settled() {
    await Promise.all(this.#writing);
  }

  async getInputProcessors() {
    return [this.#processor];
  }

  async getOutputProcessors() {
    return [this.#processor];
  }

  async getThreadById({ threadId }: { threadId: string }) {
    const pending = this.#pending.get(threadId);
    if (pending) return pending;
    try {
      const conversation = await this.#find(threadId);
      return conversation ? this.#remember(conversation) : null;
    } catch (error) {
      this.#log.warn('thread lookup failed', error);
      return null;
    }
  }

  async listThreads({ filter, page, perPage, orderBy }: StorageListThreadsInput) {
    const conversations = await this.#client.shortTerm.listConversations({ ...(filter?.resourceId ? { userId: filter.resourceId } : {}), limit: MAX_LISTED });
    const wanted = Object.entries(filter?.metadata ?? {});
    const field = orderBy?.field ?? 'updatedAt';
    const sign = orderBy?.direction === 'ASC' ? 1 : -1;
    const threads = conversations
      .map((c) => this.#remember(c))
      .filter((t) => wanted.every(([key, value]) => t.metadata?.[key] === value))
      .sort((a, b) => sign * (a[field].getTime() - b[field].getTime()));
    const { slice, ...info } = paginate(threads, page, perPage);
    return { threads: slice, ...info };
  }

  async saveThread({ thread }: { thread: StorageThreadType }) {
    if (!this.#conversations.has(thread.id)) this.#pending.set(thread.id, thread);
    return thread;
  }

  async updateThread({ id, title, metadata }: { id: string; title?: string; metadata?: Record<string, unknown> }) {
    const thread = await this.getThreadById({ threadId: id });
    if (!thread) throw new Error(`Thread ${id} not found`);
    return this.saveThread({ thread: { ...thread, title: title ?? thread.title, metadata: { ...thread.metadata, ...metadata }, updatedAt: new Date() } });
  }

  async deleteThread(threadId: string) {
    const conversation = this.#pending.has(threadId) ? null : await this.#find(threadId);
    if (conversation) await this.#client.shortTerm.deleteConversation(conversation.id);
    this.#pending.delete(threadId);
    this.#conversations.delete(threadId);
    await this.clearThreadStream(threadId, conversation?.userId);
  }

  async recall({ threadId, resourceId, page, perPage = false, orderBy }: StorageListMessagesInput) {
    const id = Array.isArray(threadId) ? threadId[0] : threadId;
    const conversation = this.#pending.has(id) ? null : await this.#find(id, resourceId);
    if (!conversation) return { messages: [], total: 0, page: page ?? 0, perPage, hasMore: false };
    const thread = this.#remember(conversation);
    const { messages } = await this.#client.shortTerm.getConversation(conversation.id, { limit: MAX_THREAD_MESSAGES });
    const ordered = orderBy?.direction === 'DESC' ? [...messages].reverse() : messages;
    const { slice, ...info } = paginate(ordered, page, perPage);
    return { messages: slice.map((m) => toMessage(m, thread)), ...info };
  }

  async saveMessages({ messages }: { messages: MastraDBMessage[] }) {
    for (const message of messages) {
      const text = textOf(message);
      if (!message.threadId || !text || !(isUserTurn(message) || message.role === 'assistant')) continue;
      const userId = message.resourceId ?? this.#pending.get(message.threadId)?.resourceId;
      const { conversationId } = await this.#open(message.threadId, userId, text);
      await this.#client.shortTerm.addMessage(conversationId, message.role === 'assistant' ? 'assistant' : 'user', text);
    }
    return { messages };
  }

  async deleteMessages(input: MessageDeleteInput) {
    for (const item of Array.isArray(input) ? input : [input]) await this.#client.shortTerm.deleteMessage(typeof item === 'string' ? item : item.id);
  }

  async getWorkingMemory() {
    return null;
  }

  async getWorkingMemoryTemplate() {
    return null;
  }

  async updateWorkingMemory() {}

  async __experimental_updateWorkingMemoryVNext() {
    return { success: false, reason: 'NAMS memory has no Mastra working memory' };
  }

  async cloneThread(): Promise<never> {
    throw new Error('NAMS memory cannot clone a thread');
  }
}
