import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Memory } from '@mastra/memory';
import { MASTRA_RESOURCE_ID_KEY, MASTRA_THREAD_ID_KEY, RequestContext } from '@mastra/core/request-context';
import type { MemoryClient } from '@neo4j-labs/agent-memory';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGraphAgent } from '../src/mastra/agents/graph-agents';
import { THREAD_KEY } from '../src/memory/conversations';
import { NamsMemory } from '../src/memory/nams-memory';
import { alignWithGraph, companiesOntology, useOntology, type GraphSchema } from '../src/memory/ontology';
import { createNamsProcessor, formatMemories } from '../src/memory/processors';
import { createNamsTools, GRAPH_QUERY } from '../src/memory/tools';
import { fakeNams, userMessage } from './fake-nams';

const KEYS = ['NAMS_API_KEY', 'NAMS_MEMORY', 'NAMS_MODE', 'NAMS_WORKSPACE_ID', 'MASTRA_OM', 'MASTRA_MEMORY_DB', 'OPENAI_API_KEY'];
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.MASTRA_MEMORY_DB = join(tmpdir(), `mastra-memory-test-${process.pid}.db`);
});
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});

const config = { apiKey: 'nams_test', logger: { warn: () => {}, error: () => {} } };
const hits = [{ content: 'Works at Nordwind Turbines', source: 'long-term' as const, type: 'fact' }];

const scope = (userId = 'alice', threadId = 'thread-1') => {
  const requestContext = new RequestContext();
  requestContext.set(MASTRA_RESOURCE_ID_KEY, userId);
  requestContext.set(MASTRA_THREAD_ID_KEY, threadId);
  return requestContext;
};

async function turn(processor: ReturnType<typeof createNamsProcessor>, requestContext: RequestContext, text: string, answer: string) {
  const added: { history: unknown[]; system: string[] } = { history: [], system: [] };
  const messageList = { add: (m: unknown[]) => added.history.push(...m), addSystem: (system: string) => added.system.push(system) };
  const state = {};
  await processor.processInput({ messages: [userMessage(text)], messageList, requestContext, state } as never);
  await processor.processOutputResult({ messageList, requestContext, state, result: { text: answer, steps: [{ text: answer }] } } as never);
  return added;
}

describe('NAMS processor beside Mastra memory', () => {
  it('adds what NAMS recalls and saves the turn, and leaves the thread history to Mastra', async () => {
    const { client, conversations } = fakeNams();
    const processor = createNamsProcessor({ client, config, retrieve: async () => hits, trace: async () => {} });
    await turn(processor, scope(), 'I work at Nordwind Turbines.', 'Noted.');
    const added = await turn(processor, scope(), 'Where do I work?', 'Nordwind Turbines.');

    expect(added).toEqual({ history: [], system: [formatMemories(hits)] });
    expect(conversations).toHaveLength(1);
    expect(conversations[0]).toMatchObject({ userId: 'alice', metadata: { [THREAD_KEY]: 'thread-1' } });
    expect(conversations[0].messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('does nothing without a user and a thread on the request', async () => {
    const { client, conversations } = fakeNams();
    const processor = createNamsProcessor({ client, config, retrieve: async () => hits, trace: async () => {} });
    expect(await turn(processor, new RequestContext(), 'Hi', 'Hello.')).toEqual({ history: [], system: [] });
    expect(conversations).toHaveLength(0);
  });

  it('keeps the agent answering when NAMS fails', async () => {
    const failing = { shortTerm: new Proxy({}, { get: () => async () => Promise.reject(Object.assign(new Error('down'), { statusCode: 503 })) }) } as unknown as MemoryClient;
    const processor = createNamsProcessor({ client: failing, config, retrieve: async () => hits, trace: async () => {} });
    expect(await turn(processor, scope(), 'Hi', 'Hello.')).toEqual({ history: [], system: [] });
  });
});

describe('NAMS memory tools', () => {
  const run = (tool: { execute?: (...args: never[]) => unknown }, input: unknown, requestContext?: RequestContext) =>
    (tool.execute as (input: unknown, context: unknown) => Promise<Record<string, unknown>>)(input, { requestContext });

  it('search and graph read the memory of the user on the request, never one named by the model', async () => {
    const rows = [{ name: 'Siemens', type: 'Organization', mentions: 3, conversations: 2, related: [{ relationship: 'HAS_COMPETITOR', to: 'ABB', type: 'Organization' }] }];
    const { client, queries } = fakeNams({ rows });
    const searched: unknown[] = [];
    const tools = createNamsTools({ client, config, retrieve: async (_client, who, _conversation, query) => (searched.push([who, query]), hits) });

    expect(await run(tools.memorySearch, { query: 'employer', userId: 'bob' }, scope('alice'))).toEqual({ memories: [{ source: 'long-term', type: 'fact', content: 'Works at Nordwind Turbines' }] });
    expect(searched).toEqual([[{ userId: 'alice' }, 'employer']]);

    expect(await run(tools.memoryGraph, { entity: ' Siemens ', userId: 'bob' }, scope('alice'))).toEqual({ entities: rows });
    expect(queries).toEqual([{ cypher: GRAPH_QUERY, params: { userId: 'alice', name: 'Siemens', limit: 15 } }]);
  });

  it('the graph query stays inside the conversations of one user', () => {
    expect(GRAPH_QUERY).toContain('(c:Conversation {userId: $userId})');
    expect(GRAPH_QUERY).toContain('o IN own');
    expect(GRAPH_QUERY).not.toMatch(/\b(CREATE|MERGE|SET|DELETE|REMOVE)\b/);
  });

  it('remember writes the fact into the conversation of this thread, for NAMS to extract', async () => {
    const { client, conversations } = fakeNams();
    const tools = createNamsTools({ client, config });
    expect(await run(tools.memoryRemember, { fact: 'The user covers EV battery suppliers.' }, scope('alice', 'thread-9'))).toMatchObject({ saved: true });
    expect(conversations).toHaveLength(1);
    expect(conversations[0]).toMatchObject({ userId: 'alice', metadata: { [THREAD_KEY]: 'thread-9' } });
    expect(conversations[0].messages).toMatchObject([{ role: 'assistant', content: 'Remembered: The user covers EV battery suppliers.', metadata: { namsKind: 'remembered' } }]);
  });

  it('shares the conversation the processor opened for the thread', async () => {
    const { client, conversations } = fakeNams();
    const processor = createNamsProcessor({ client, config, retrieve: async () => [], trace: async () => {} });
    const tools = createNamsTools({ client, config, directory: processor.directory });
    await turn(processor, scope(), 'Please remember I cover EV battery suppliers.', 'Done.');
    await run(tools.memoryRemember, { fact: 'The user covers EV battery suppliers.' }, scope());
    expect(conversations).toHaveLength(1);
    expect(conversations[0].messages).toHaveLength(3);
  });

  it('answers with an error the model can read when there is no user, or NAMS is down', async () => {
    const { client } = fakeNams();
    expect(await run(createNamsTools({ client, config }).memoryGraph, {})).toMatchObject({ error: expect.stringContaining('no user') });

    const failing = { shortTerm: new Proxy({}, { get: () => async () => Promise.reject(new Error('down')) }), query: { cypher: async () => Promise.reject(new Error('down')) } } as unknown as MemoryClient;
    const tools = createNamsTools({ client: failing, config });
    for (const [tool, input] of [[tools.memorySearch, { query: 'employer' }], [tools.memoryRemember, { fact: 'A durable fact.' }], [tools.memoryGraph, {}]] as const) {
      expect(await run(tool, input, scope())).toMatchObject({ error: expect.stringContaining('unavailable') });
    }
  });
});

describe('companies ontology', () => {
  const graph: GraphSchema = {
    nodes: ['Person', 'Organization', 'IndustryCategory', 'City', 'Country', 'Article', 'Chunk', 'Fewshot'].map((label) => ({ label })),
    relationships: [
      '(:Organization)-[:HAS_COMPETITOR]->(:Organization)',
      '(:Article)-[:HAS_CHUNK]->(:Chunk)',
      '(:Organization)-[:HAS_BOARD_MEMBER]->(:Person)',
      '(:Organization)-[:HAS_INVESTOR]->(:Person)',
      '(:Organization)-[:HAS_INVESTOR]->(:Organization)',
      '(:Person)-[:HAS_PARENT]->(:Person)',
      '(:Article)-[:MENTIONS]->(:Organization)',
      '(:Organization)-[:HAS_SUBSIDIARY]->(:Organization)',
      '(:Organization)-[:HAS_CEO]->(:Person)',
      '(:Person)-[:HAS_CHILD]->(:Person)',
      '(:City)-[:IN_COUNTRY]->(:Country)',
      '(:Organization)-[:HAS_CATEGORY]->(:IndustryCategory)',
      '(:Organization)-[:HAS_SUPPLIER]->(:Organization)',
      '(:Organization)-[:IN_CITY]->(:City)',
    ],
  };

  it('uses the labels and relationship types of the companies graph, plus three about the user', () => {
    const { labels, relationships } = alignWithGraph(companiesOntology, graph);
    expect(labels.memoryOnly).toEqual([]);
    expect(labels.graphOnly).toEqual(['Article', 'Chunk', 'Fewshot']);
    expect(relationships.shared).toHaveLength(12);
    expect(relationships.memoryOnly).toEqual(['(:Person)-[:WORKS_FOR]->(:Organization)', '(:Person)-[:INTERESTED_IN]->(:Organization)', '(:Person)-[:INTERESTED_IN]->(:IndustryCategory)']);
    expect(relationships.graphOnly).toEqual(['(:Article)-[:HAS_CHUNK]->(:Chunk)', '(:Article)-[:MENTIONS]->(:Organization)']);
  });

  it('declares every type a relationship points at', () => {
    const labels = companiesOntology.entity_types.map((t) => t.label);
    for (const r of companiesOntology.relationships) expect(labels).toEqual(expect.arrayContaining([r.source, r.target]));
  });
});

describe('ontology switch', () => {
  const system = { id: 'ont_default', name: 'nams-default', is_system: true, is_active: true };
  const own = { id: 'ont_companies', name: 'companies', is_system: false, is_active: false };

  function fakeApi(ontologies: object[]) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, { method, body }: { method: string; body?: string }) => {
      const path = url.replace('https://memory.neo4jlabs.com/v1', '');
      calls.push(`${method} ${path}${path === '/ontologies/active' && body ? ` ${JSON.parse(body).version_id}` : ''}`);
      const answer =
        method === 'GET' && path === '/ontologies' ? { ontologies }
        : method === 'GET' ? { versions: [{ id: `${path.split('/').pop()}_v1`, revision: 1 }, { id: `${path.split('/').pop()}_v2`, revision: 2 }] }
        : method === 'PUT' ? { id: 'ont_companies_v3', revision: 3 }
        : path === '/ontologies' ? { id: 'ont_companies_v1', revision: 1 }
        : {};
      return new Response(JSON.stringify(answer), { status: 200 });
    });
    return calls;
  }
  afterEach(() => vi.unstubAllGlobals());

  it('creates the companies ontology the first time, then activates it', async () => {
    const calls = fakeApi([system]);
    expect(await useOntology(config, 'companies')).toMatchObject({ name: 'companies', created: true, revision: 1 });
    expect(calls).toEqual(['GET /ontologies', 'POST /ontologies', 'POST /ontologies/active ont_companies_v1']);
  });

  it('switches between the two without writing a new revision', async () => {
    const calls = fakeApi([system, own]);
    await useOntology(config, 'companies');
    await useOntology(config, 'default');
    expect(calls).toEqual([
      'GET /ontologies', 'GET /ontologies/ont_companies', 'POST /ontologies/active ont_companies_v2',
      'GET /ontologies', 'GET /ontologies/ont_default', 'POST /ontologies/active ont_default_v2',
    ]);
  });

  it('writes a new revision only when asked to update', async () => {
    const calls = fakeApi([system, own]);
    expect(await useOntology(config, 'companies', { update: true })).toMatchObject({ created: false, revision: 3 });
    expect(calls).toEqual(['GET /ontologies', 'PUT /ontologies/ont_companies', 'POST /ontologies/active ont_companies_v3']);
  });
});

describe('NAMS mode', () => {
  const names = (items: { id?: string }[]) => items.map((p) => p.id);

  it('memory (default): NAMS is the agent memory, with the three memory tools', async () => {
    process.env.NAMS_API_KEY = 'nams_test';
    const agent = createGraphAgent('local');
    expect(await agent.getMemory()).toBeInstanceOf(NamsMemory);
    expect(Object.keys(await agent.listTools())).toEqual(expect.arrayContaining(['memorySearch', 'memoryRemember', 'memoryGraph']));
  });

  it('processors: Mastra Memory keeps the thread, the NAMS processor and tools sit beside it', async () => {
    process.env.NAMS_API_KEY = 'nams_test';
    process.env.NAMS_MODE = 'processors';
    const agent = createGraphAgent('local');
    expect(await agent.getMemory()).toBeInstanceOf(Memory);
    expect(names(await agent.listConfiguredInputProcessors() as { id?: string }[])).toContain('nams-memory');
    expect(names(await agent.listConfiguredOutputProcessors() as { id?: string }[])).toContain('nams-memory');
    expect(Object.keys(await agent.listTools())).toEqual(expect.arrayContaining(['memorySearch', 'memoryRemember', 'memoryGraph']));
  });

  it('processors without a NAMS key: Mastra Memory alone, no NAMS tools', async () => {
    process.env.NAMS_MODE = 'processors';
    const agent = createGraphAgent('local');
    expect(await agent.getMemory()).toBeInstanceOf(Memory);
    expect(Object.keys(await agent.listTools())).not.toContain('memorySearch');
  });

  it('rejects an unknown mode', () => {
    process.env.NAMS_MODE = 'wrapper';
    expect(() => createGraphAgent('local')).toThrow('NAMS_MODE must be one of memory, processors');
  });
});
