import { MastraMemory, type MastraDBMessage, type MessageDeleteInput, type StorageThreadType } from '@mastra/core/memory';
import type { StorageListMessagesInput, StorageListThreadsInput } from '@mastra/core/storage';
import type { MemoryClient } from '@neo4j-labs/agent-memory';
import { getLogger, type NamsConfig } from '@neo4j-labs/nams-ai-provider';
import { ConversationDirectory, threadIdOf, type Conversation } from './conversations';
import { createNamsProcessor, isUserTurn, LAST_MESSAGES, textOf, toMessage, type NamsProcessor, type NamsProcessorOptions } from './processors';

const MAX_THREAD_MESSAGES = 500;

export interface NamsMemoryOptions extends Pick<NamsProcessorOptions, 'retrieve' | 'trace'> {
  client: MemoryClient;
  config: NamsConfig;
  directory?: ConversationDirectory;
}

const toThread = (c: Conversation): StorageThreadType => ({
  id: threadIdOf(c),
  title: (typeof c.metadata?.title === 'string' && c.metadata.title) || c.title || '',
  resourceId: c.userId ?? '',
  createdAt: new Date(c.createdAt || Date.now()),
  updatedAt: new Date(c.updatedAt || c.createdAt || Date.now()),
  metadata: c.metadata,
});

function paginate<T>(items: T[], page = 0, perPage: number | false = 100) {
  const slice = perPage === false ? items : items.slice(page * perPage, (page + 1) * perPage);
  return { slice, total: items.length, page, perPage, hasMore: perPage !== false && (page + 1) * perPage < items.length };
}

export class NamsMemory extends MastraMemory {
  readonly #client: MemoryClient;
  readonly #directory: ConversationDirectory;
  readonly #pending = new Map<string, StorageThreadType>();
  readonly #processor: NamsProcessor;

  constructor({ client, config, directory = new ConversationDirectory(client), retrieve, trace }: NamsMemoryOptions) {
    super({ name: 'nams', options: { lastMessages: LAST_MESSAGES, semanticRecall: false, workingMemory: { enabled: false } } });
    this.#client = client;
    this.#directory = directory;
    this.#processor = createNamsProcessor({ client, config, directory, history: true, drafts: this.#pending, retrieve, trace });
  }

  get #log() {
    return getLogger(this.#client);
  }

  #find(threadId: string, userId?: string) {
    return this.#pending.has(threadId) ? null : this.#directory.find(threadId, userId);
  }

  async settled() {
    await this.#processor.settled();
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
      const conversation = await this.#directory.find(threadId);
      return conversation ? toThread(conversation) : null;
    } catch (error) {
      this.#log.warn('thread lookup failed', error);
      return null;
    }
  }

  async listThreads({ filter, page, perPage, orderBy }: StorageListThreadsInput) {
    const conversations = await this.#directory.list(filter?.resourceId);
    const wanted = Object.entries(filter?.metadata ?? {});
    const field = orderBy?.field ?? 'updatedAt';
    const sign = orderBy?.direction === 'ASC' ? 1 : -1;
    const threads = conversations
      .map((c) => toThread(this.#directory.note(c)))
      .filter((t) => wanted.every(([key, value]) => t.metadata?.[key] === value))
      .sort((a, b) => sign * (a[field].getTime() - b[field].getTime()));
    const { slice, ...info } = paginate(threads, page, perPage);
    return { threads: slice, ...info };
  }

  async saveThread({ thread }: { thread: StorageThreadType }) {
    if (!this.#directory.has(thread.id)) this.#pending.set(thread.id, thread);
    return thread;
  }

  async updateThread({ id, title, metadata }: { id: string; title?: string; metadata?: Record<string, unknown> }) {
    const thread = await this.getThreadById({ threadId: id });
    if (!thread) throw new Error(`Thread ${id} not found`);
    return this.saveThread({ thread: { ...thread, title: title ?? thread.title, metadata: { ...thread.metadata, ...metadata }, updatedAt: new Date() } });
  }

  async deleteThread(threadId: string) {
    const conversation = await this.#find(threadId);
    if (conversation) await this.#client.shortTerm.deleteConversation(conversation.id);
    this.#pending.delete(threadId);
    this.#directory.forget(threadId);
    await this.clearThreadStream(threadId, conversation?.userId);
  }

  async recall({ threadId, resourceId, page, perPage = false, orderBy }: StorageListMessagesInput) {
    const id = Array.isArray(threadId) ? threadId[0] : threadId;
    const conversation = await this.#find(id, resourceId);
    if (!conversation) return { messages: [], total: 0, page: page ?? 0, perPage, hasMore: false };
    const thread = toThread(conversation);
    const { messages } = await this.#client.shortTerm.getConversation(conversation.id, { limit: MAX_THREAD_MESSAGES });
    const ordered = orderBy?.direction === 'DESC' ? [...messages].reverse() : messages;
    const { slice, ...info } = paginate(ordered, page, perPage);
    return { messages: slice.map((m) => toMessage(m, thread)), ...info };
  }

  async saveMessages({ messages }: { messages: MastraDBMessage[] }) {
    for (const message of messages) {
      const text = textOf(message);
      if (!message.threadId || !text || !(isUserTurn(message) || message.role === 'assistant')) continue;
      const draft = this.#pending.get(message.threadId);
      const { conversationId } = await this.#directory.open(message.threadId, message.resourceId ?? draft?.resourceId, draft?.title || text, { skipLookup: draft !== undefined });
      this.#pending.delete(message.threadId);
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
