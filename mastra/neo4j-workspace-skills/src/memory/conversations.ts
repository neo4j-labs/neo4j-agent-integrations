import type { MemoryClient } from '@neo4j-labs/agent-memory';

export type Conversation = Awaited<ReturnType<MemoryClient['shortTerm']['createConversation']>>;

export const THREAD_KEY = 'mastraThreadId';
const MAX_LISTED = 100;

const isMissing = (error: unknown) => (error as { statusCode?: number })?.statusCode === 404;

export const threadIdOf = (conversation: Conversation) =>
  typeof conversation.metadata?.[THREAD_KEY] === 'string' ? (conversation.metadata[THREAD_KEY] as string) : conversation.id;

export class ConversationDirectory {
  readonly #client: MemoryClient;
  readonly #known = new Map<string, string>();

  constructor(client: MemoryClient) {
    this.#client = client;
  }

  has(threadId: string) {
    return this.#known.has(threadId);
  }

  note(conversation: Conversation) {
    this.#known.set(threadIdOf(conversation), conversation.id);
    return conversation;
  }

  forget(threadId: string) {
    this.#known.delete(threadId);
  }

  list(userId?: string) {
    return this.#client.shortTerm.listConversations({ ...(userId ? { userId } : {}), limit: MAX_LISTED });
  }

  async find(threadId: string, userId?: string): Promise<Conversation | null> {
    const direct = await this.#client.shortTerm.getConversationMetadata(this.#known.get(threadId) ?? threadId).catch((error) => {
      if (isMissing(error)) return null;
      throw error;
    });
    const found = direct ?? (await this.list(userId)).find((c) => c.metadata?.[THREAD_KEY] === threadId) ?? null;
    return found ? this.note(found) : null;
  }

  async open(threadId: string, userId: string | undefined, title: string, { skipLookup = false } = {}): Promise<{ conversationId: string; isNew: boolean }> {
    const existing = skipLookup ? null : await this.find(threadId, userId);
    if (existing) return { conversationId: existing.id, isNew: false };
    if (!userId) throw new Error(`Thread ${threadId} has no resource, so NAMS has no user to keep it under`);
    const created = await this.#client.shortTerm.createConversation({ userId, metadata: { [THREAD_KEY]: threadId, title: title.replace(/\s+/g, ' ').slice(0, 60) } });
    this.#known.set(threadId, created.id);
    return { conversationId: created.id, isNew: true };
  }
}
