import { createTool } from '@mastra/core/tools';
import type { RequestContext } from '@mastra/core/request-context';
import type { MemoryClient } from '@neo4j-labs/agent-memory';
import { getLogger, retrieveMemories, type NamsConfig } from '@neo4j-labs/nams-ai-provider';
import { z } from 'zod';
import { ConversationDirectory } from './conversations';
import { turnScope } from './processors';

const MAX_HITS = 8;
const MAX_ENTITIES = 15;
const MAX_TEXT = 500;
const REMEMBERED = 'Remembered: ';

export const GRAPH_QUERY = `
MATCH (c:Conversation {userId: $userId})-[:HAS_MESSAGE|HAS_STEP]->(src)-[:MENTIONS|INFLUENCED]->(e:Entity)
WITH e, count(DISTINCT src) AS mentions, count(DISTINCT c) AS conversations
WITH collect({e: e, mentions: mentions, conversations: conversations}) AS mine
UNWIND mine AS row
WITH row.e AS e, row.mentions AS mentions, row.conversations AS conversations, [m IN mine | m.e] AS own
WHERE $name = '' OR toLower(e.name) CONTAINS toLower($name)
OPTIONAL MATCH (e)-[r]-(o:Entity) WHERE o IN own AND type(r) <> 'SAME_AS'
WITH e, mentions, conversations,
     [x IN collect(DISTINCT CASE WHEN r IS NULL THEN null
                                 WHEN startNode(r) = e THEN {relationship: type(r), to: o.name, type: o.type}
                                 ELSE {relationship: type(r), from: o.name, type: o.type} END) WHERE x IS NOT NULL][..12] AS related
RETURN e.name AS name, e.type AS type, mentions, conversations, related
ORDER BY mentions DESC, name LIMIT $limit`;

export interface NamsToolsOptions {
  client: MemoryClient;
  config: NamsConfig;
  directory?: ConversationDirectory;
  retrieve?: typeof retrieveMemories;
}

const cap = (text: string) => (text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT - 1)}…`);

export function createNamsTools({ client, config, directory = new ConversationDirectory(client), retrieve = retrieveMemories }: NamsToolsOptions) {
  const unavailable = (what: string, error: unknown) => {
    getLogger(client).warn(`${what} failed`, error);
    return { error: 'Long-term memory is unavailable right now. Answer without it and say so.' };
  };
  const guarded = async <T>(what: string, requestContext: RequestContext | undefined, run: (scope: { userId: string; threadId: string }) => Promise<T>) => {
    const scope = turnScope(requestContext);
    if (!scope) return { error: 'This request names no user and thread, so there is no memory to use.' };
    try {
      return await run(scope);
    } catch (error) {
      return unavailable(what, error);
    }
  };
  const conversationFor = async ({ userId, threadId }: { userId: string; threadId: string }, title: string) => (await directory.open(threadId, userId, title)).conversationId;

  const memorySearch = createTool({
    id: 'memory-search',
    description:
      'Search what this user said or was told in earlier sessions (Neo4j Agent Memory). Use it when the recalled memory in the system message does not cover the question. Returns the best matching memories with their source.',
    inputSchema: z.object({ query: z.string().min(2).describe('What to look for, in plain words') }),
    execute: async ({ query }, { requestContext }) =>
      guarded('memory search', requestContext, async (scope) => {
        const memories = await retrieve(client, { userId: scope.userId }, await conversationFor(scope, query), query, MAX_HITS, config);
        return { memories: memories.map(({ source, type, content }) => ({ source, type, content: cap(content) })) };
      }),
  });

  const memoryRemember = createTool({
    id: 'memory-remember',
    description:
      'Save one durable fact about this user for later sessions: a preference, their role, a company or industry they follow, a decision. Write it as a full sentence naming people, companies and places. Not for facts from the companies graph.',
    inputSchema: z.object({ fact: z.string().min(5).max(MAX_TEXT).describe('The fact, as one self-contained sentence') }),
    execute: async ({ fact }, { requestContext }) =>
      guarded('memory remember', requestContext, async (scope) => {
        await client.shortTerm.addMessage(await conversationFor(scope, fact), 'assistant', `${REMEMBERED}${fact}`, { metadata: { namsKind: 'remembered' } });
        return { saved: true, note: 'Stored. Entities and relationships are extracted from it in the background.' };
      }),
  });

  const memoryGraph = createTool({
    id: 'memory-graph',
    description:
      'Read the memory graph for this user: the people, companies, places and topics from their conversations, how often each came up, and how they connect to each other. Pass a name to look at one entity, or leave it empty for the most mentioned. Entity types follow the active ontology, so with the companies ontology a type is also a label in the companies graph.',
    inputSchema: z.object({ entity: z.string().max(120).optional().describe('Part of an entity name, or empty for the most mentioned') }),
    execute: async ({ entity }, { requestContext }) =>
      guarded('memory graph', requestContext, async ({ userId }) => {
        const { rows } = await client.query.cypher({ cypher: GRAPH_QUERY, params: { userId, name: entity?.trim() ?? '', limit: MAX_ENTITIES } });
        return { entities: rows };
      }),
  });

  return { memorySearch, memoryRemember, memoryGraph };
}
