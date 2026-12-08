import type { MastraDBMessage } from '@mastra/core/memory';
import type { MemoryClient } from '@neo4j-labs/agent-memory';

export function fakeNams({ rows = [] as unknown[] } = {}) {
  const conversations: { id: string; userId: string; metadata: Record<string, unknown>; createdAt: string; messages: { id: string; role: 'user' | 'assistant'; content: string; timestamp: string; metadata?: Record<string, unknown> }[] }[] = [];
  const queries: { cypher: string; params?: Record<string, unknown> }[] = [];
  const missing = () => Promise.reject(Object.assign(new Error('conversation not found'), { statusCode: 404 }));
  const byId = (id: string) => conversations.find((c) => c.id === id);
  const shortTerm = {
    createConversation: async ({ userId, metadata = {} }: { userId: string; metadata?: Record<string, unknown> }) => {
      const conversation = { id: `conv-${conversations.length + 1}`, userId, metadata, createdAt: '2026-12-08T10:00:00Z', messages: [] };
      conversations.push(conversation);
      return conversation;
    },
    getConversationMetadata: async (id: string) => byId(id) ?? missing(),
    getConversation: async (id: string, { limit = 100 } = {}) => ({ ...byId(id)!, messages: byId(id)!.messages.slice(-limit) }),
    listConversations: async ({ userId }: { userId?: string } = {}) => conversations.filter((c) => !userId || c.userId === userId),
    addMessage: async (id: string, role: 'user' | 'assistant', content: string, options: { metadata?: Record<string, unknown> } = {}) => {
      const message = { id: `m-${byId(id)!.messages.length + 1}`, role, content, timestamp: '2026-12-08T10:00:01Z', ...(options.metadata ? { metadata: options.metadata } : {}) };
      byId(id)!.messages.push(message);
      return message;
    },
    deleteConversation: async (id: string) => void conversations.splice(conversations.indexOf(byId(id)!), 1),
  };
  const query = {
    cypher: async (input: { cypher: string; params?: Record<string, unknown> }) => {
      queries.push(input);
      return { columns: [], rows };
    },
  };
  return { conversations, queries, client: { shortTerm, query } as unknown as MemoryClient };
}

export const userMessage = (text: string, role: 'user' | 'signal' = 'user') =>
  ({ id: 'in-1', role, ...(role === 'signal' ? { type: 'user' } : {}), createdAt: new Date(), content: { format: 2, parts: [{ type: 'text', text }] } }) as MastraDBMessage;
