import type { MastraDBMessage } from '@mastra/core/memory';
import { MASTRA_RESOURCE_ID_KEY, MASTRA_THREAD_ID_KEY, RequestContext } from '@mastra/core/request-context';
import type { MemoryClient } from '@neo4j-labs/agent-memory';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { namsConfig, neo4jSandboxEnv } from '../src/config';
import { createGraphAgent } from '../src/mastra/agents/graph-agents';
import { extractionStates, failure, isStalled } from '../src/memory/health';
import { memoryEnabled, namsMemory } from '../src/memory/nams';
import { formatMemories, NamsMemory, THREAD_KEY } from '../src/memory/nams-memory';
import { traceSteps, type TraceInput } from '../src/memory/reasoning';
import { scopeContext } from '../src/memory/scope';

const KEYS = ['NAMS_API_KEY', 'NAMS_MEMORY', 'NAMS_WORKSPACE_ID', 'NAMS_USER_ID', 'OPENAI_API_KEY'];
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  process.env.OPENAI_API_KEY = 'sk-test';
});
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});

function fakeNams() {
  const conversations: { id: string; userId: string; metadata: Record<string, unknown>; createdAt: string; messages: { id: string; role: 'user' | 'assistant'; content: string; timestamp: string }[] }[] = [];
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
    addMessage: async (id: string, role: 'user' | 'assistant', content: string) => {
      const message = { id: `m-${byId(id)!.messages.length + 1}`, role, content, timestamp: '2026-12-08T10:00:01Z' };
      byId(id)!.messages.push(message);
      return message;
    },
    deleteConversation: async (id: string) => void conversations.splice(conversations.indexOf(byId(id)!), 1),
  };
  return { conversations, client: { shortTerm } as unknown as MemoryClient };
}

const userMessage = (text: string, role: 'user' | 'signal' = 'user') =>
  ({ id: 'in-1', role, ...(role === 'signal' ? { type: 'user' } : {}), createdAt: new Date(), content: { format: 2, parts: [{ type: 'text', text }] } }) as MastraDBMessage;

async function turn(memory: NamsMemory, { thread, user, message, answer }: { thread: string; user: string; message: MastraDBMessage; answer: string }) {
  const requestContext = new RequestContext();
  const existing = await memory.getThreadById({ threadId: thread });
  requestContext.set('MastraMemory', { thread: existing ?? (await memory.createThread({ threadId: thread, resourceId: user })), resourceId: user });
  const added: { history: MastraDBMessage[]; system: string[] } = { history: [], system: [] };
  const messageList = { add: (m: MastraDBMessage[]) => added.history.push(...m), addSystem: (text: string) => added.system.push(text) };
  const [processor] = await memory.getInputProcessors();
  const state = {};
  await processor.processInput({ messages: [message], messageList, requestContext, state } as never);
  await processor.processOutputResult({ messageList, requestContext, state, result: { text: `Let me look. ${answer}`, steps: [{ text: 'Let me look. ' }, { text: answer }] } } as never);
  return added;
}

describe('scripts', () => {
  it('pass the user as the resource and always a thread, which Mastra memory needs', () => {
    const context = scopeContext(new RequestContext(), { userId: 'alice', threadId: 'thread-1' });
    expect(context.get(MASTRA_RESOURCE_ID_KEY)).toBe('alice');
    expect(context.get(MASTRA_THREAD_ID_KEY)).toBe('thread-1');
    expect(scopeContext(new RequestContext(), { userId: 'alice' }).get(MASTRA_THREAD_ID_KEY)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('NAMS switch', () => {
  it('is off without a key, so the agent gets no memory', async () => {
    expect(memoryEnabled()).toBe(false);
    expect(namsMemory()).toBeUndefined();
    expect(await createGraphAgent('local').getMemory()).toBeUndefined();
  });

  it('is on with a key: the agent memory is NAMS, with the workspace id', async () => {
    process.env.NAMS_API_KEY = 'nams_test';
    process.env.NAMS_WORKSPACE_ID = 'ws-1';
    expect(namsConfig()).toMatchObject({ apiKey: 'nams_test', workspaceId: 'ws-1' });
    expect(await createGraphAgent('local').getMemory()).toBeInstanceOf(NamsMemory);
  });

  it('NAMS_MEMORY=off wins over a key', () => {
    process.env.NAMS_API_KEY = 'nams_test';
    process.env.NAMS_MEMORY = 'off';
    expect(memoryEnabled()).toBe(false);
  });

  it('never puts NAMS settings in the sandbox environment', () => {
    process.env.NAMS_API_KEY = 'nams_test';
    expect(Object.keys(neo4jSandboxEnv()).some((k) => k.startsWith('NAMS'))).toBe(false);
  });
});

describe('NAMS memory', () => {
  const config = { apiKey: 'nams_test', logger: { warn: () => {}, error: () => {} } };
  const hits = [{ content: 'Works at Nordwind Turbines', source: 'long-term' as const, type: 'fact' }];

  it('makes a thread a NAMS conversation with its first message and saves the turn once', async () => {
    const { client, conversations } = fakeNams();
    const memory = new NamsMemory({ client, config, retrieve: async () => [], trace: async () => {} });
    const added = await turn(memory, { thread: 'studio-thread', user: 'alice', message: userMessage('I work at Nordwind Turbines.'), answer: 'Noted.' });

    expect(conversations).toHaveLength(1);
    expect(conversations[0]).toMatchObject({ userId: 'alice', metadata: { [THREAD_KEY]: 'studio-thread', title: 'I work at Nordwind Turbines.' } });
    expect(conversations[0].messages.map((m) => [m.role, m.content])).toEqual([['user', 'I work at Nordwind Turbines.'], ['assistant', 'Noted.']]);
    expect(added).toEqual({ history: [], system: [] });
  });

  it('gives a later turn the thread history and what NAMS recalls about the user', async () => {
    const { client, conversations } = fakeNams();
    const memory = new NamsMemory({ client, config, retrieve: async () => hits, trace: async () => {} });
    await turn(memory, { thread: 'studio-thread', user: 'alice', message: userMessage('I work at Nordwind Turbines.'), answer: 'Noted.' });
    const added = await turn(memory, { thread: 'studio-thread', user: 'alice', message: userMessage('Where do I work?'), answer: 'Nordwind Turbines.' });

    expect(added.history.map((m) => [m.role, m.threadId, m.content.parts[0]])).toEqual([
      ['user', 'studio-thread', { type: 'text', text: 'I work at Nordwind Turbines.' }],
      ['assistant', 'studio-thread', { type: 'text', text: 'Noted.' }],
    ]);
    expect(added.system).toEqual([formatMemories(hits)]);
    expect(conversations).toHaveLength(1);
    expect(conversations[0].messages).toHaveLength(4);
  });

  it('reads a Studio message, sent as a user signal, as the user turn', async () => {
    const { client, conversations } = fakeNams();
    await turn(new NamsMemory({ client, config, retrieve: async () => [], trace: async () => {} }), { thread: 't', user: 'alice', message: userMessage('Hello from Studio', 'signal'), answer: 'Hi.' });
    expect(conversations[0].messages[0]).toMatchObject({ role: 'user', content: 'Hello from Studio' });
  });

  it('lists NAMS conversations as threads, for one user, under the id Mastra knows', async () => {
    const { client } = fakeNams();
    const memory = new NamsMemory({ client, config, retrieve: async () => [], trace: async () => {} });
    await turn(memory, { thread: 'studio-thread', user: 'alice', message: userMessage('Hi'), answer: 'Hello.' });
    const fromScript = await client.shortTerm.createConversation({ userId: 'alice' });
    await client.shortTerm.createConversation({ userId: 'bob' });

    const { threads, total } = await new NamsMemory({ client, config, trace: async () => {} }).listThreads({ filter: { resourceId: 'alice' } });
    expect(total).toBe(2);
    expect(threads.map((t) => t.id).sort()).toEqual([fromScript.id, 'studio-thread'].sort());
    expect((await memory.recall({ threadId: 'studio-thread' })).messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('saves the turn as a reasoning trace: one step per model step, with its tool calls', async () => {
    const { client } = fakeNams();
    const traces: TraceInput[] = [];
    const memory = new NamsMemory({ client, config, retrieve: async () => [], trace: async (input) => void traces.push(input) });
    await turn(memory, { thread: 't', user: 'alice', message: userMessage('How many organizations?'), answer: '46,088.' });
    await memory.settled();
    expect(traces).toMatchObject([{ conversationId: 'conv-1', task: 'How many organizations?' }]);

    const steps = traceSteps([
      { text: 'I will count them.', toolCalls: [{ payload: { toolCallId: 'c1', toolName: 'run_query', args: { cypher: 'MATCH (o) RETURN count(o)' } } }], toolResults: [{ payload: { toolCallId: 'c1', result: { count: 46088 } } }] },
      { text: '', toolCalls: [{ payload: { toolCallId: 'c2', toolName: 'run_query', args: 'bad' } }], toolResults: [{ payload: { toolCallId: 'c2', result: 'syntax error', isError: true } }] },
      { text: 'There are 46,088.' },
    ]);
    expect(steps.map((s) => [s.reasoning, s.actionTaken, s.result])).toEqual([
      ['I will count them.', 'run_query', 'run_query: {"count":46088}'],
      ['run_query {"input":"bad"}', 'run_query', 'run_query: failed'],
      ['There are 46,088.', 'direct response', 'There are 46,088.'],
    ]);
    expect(steps[1].toolCalls[0]).toMatchObject({ args: { input: 'bad' }, failed: true });
  });

  it('keeps the agent answering when NAMS fails', async () => {
    const failing = { shortTerm: new Proxy({}, { get: () => async () => Promise.reject(Object.assign(new Error('down'), { statusCode: 503 })) }) } as unknown as MemoryClient;
    const memory = new NamsMemory({ client: failing, config, retrieve: async () => [], trace: async () => {} });
    expect(await memory.getThreadById({ threadId: 'thread-1' })).toBeNull();
    expect(await turn(memory, { thread: 'thread-1', user: 'alice', message: userMessage('Hi'), answer: 'Hello.' })).toEqual({ history: [], system: [] });
  });
});

describe('NAMS health', () => {
  it('names the workspace database when NAMS answers 424', () => {
    const health = failure({ statusCode: 424, responseBody: { error: 'external_database_error', message: 'database failed', workspaceId: 'ws-9' } });
    expect(health).toMatchObject({ ok: false, reason: 'database' });
    expect(health.detail).toContain('ws-9');
  });

  it('maps 401 to a rejected key and anything else to unreachable', () => {
    expect(failure({ statusCode: 401, responseBody: { error: 'invalid api key' } }).reason).toBe('auth');
    expect(failure(new Error('fetch failed')).reason).toBe('unreachable');
  });

  it('calls extraction stalled only when nothing was ever attempted', () => {
    expect(isStalled(extractionStates({ messages: [{ status: 'pending' }, { status: 'pending', attempts: 0 }] }))).toBe(true);
    expect(isStalled(extractionStates({ messages: [{ status: 'pending' }, { status: 'done', attempts: 1 }] }))).toBe(false);
    expect(isStalled([])).toBe(false);
  });
});
