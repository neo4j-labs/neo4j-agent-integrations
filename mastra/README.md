# Mastra + Neo4j Integration

## Overview

**[Mastra](https://mastra.ai)** is an open-source TypeScript framework for building AI agents and workflows. Agents get tools, MCP servers, memory and processors; workflows chain typed steps with suspend and resume. Models are named by a provider/model string or passed in as AI SDK models.

**Key Features:**
- `new Agent({ id, name, instructions, model, tools, memory })`, run with `.generate()` or `.stream()`
- `createTool()` with a Zod (or any Standard Schema) `inputSchema`
- `MCPClient` and `MCPServer` in `@mastra/mcp`
- `Memory` in `@mastra/memory`: message history, working memory, semantic recall, observational memory
- `@mastra/rag`: chunking, vector query tools and an in-memory `GraphRAG`
- Input and output processors around every model call
- 22 storage adapters and 20 vector stores (none of them Neo4j; see [Additional Integration Opportunities](#additional-integration-opportunities))
- Workspaces: a filesystem, a sandbox for commands, and skills (folders with a `SKILL.md`) for any agent

**Official Resources:**
- Website: [mastra.ai](https://mastra.ai)
- Documentation: [mastra.ai/docs](https://mastra.ai/docs)
- MCP docs: [mastra.ai/docs/connections/mcp](https://mastra.ai/docs/connections/mcp)
- Neo4j Agent Memory for Mastra: [neo4j.com/labs/agent-memory/how-to/typescript/mastra](https://neo4j.com/labs/agent-memory/how-to/typescript/mastra/)

> **Status of this folder.** This README documents the integration patterns. One runnable project, [neo4j-workspace-skills/](./neo4j-workspace-skills/), covers extension points 6 (workspace skill in a sandbox) and 4a (NAMS as the agent's Mastra memory), plus a NAMS processor beside Mastra's own memory, three memory tools and a domain ontology for NAMS. The other snippets were typechecked against `@mastra/core` 1.85.0 and their Cypher was run against the demo database, but they have not been run as agents. The memory plan is in [MEMORY_INTEGRATION.md](./MEMORY_INTEGRATION.md) and its tasks in [MEMORY_TASKS.md](./MEMORY_TASKS.md). See [Status](#status).

## Architecture

Six ways in, all available today. Two Neo4j backends: the knowledge graph the agent researches, and NAMS for what it remembers about each user.

```mermaid
graph TD
    User(["User / app"]) --> agent

    subgraph mastra["Mastra"]
        agent["Agent<br/>generate() / stream()"]
    end

    agent --> p1["1. MCP<br/>MCPClient"]
    agent --> p2["2. Custom tools<br/>createTool() + neo4j-driver"]
    agent --> p3["3. GraphRAG retrieval<br/>vector / hybrid search + traversal"]
    agent --> p4["4. Agent memory<br/>NamsMemory · NAMS middleware · Neo4jMastraMemory"]
    agent --> p5["5. Aura Agent<br/>over MCP"]
    agent --> p6["6. Workspace skill<br/>scripts in a sandbox"]

    p1 -->|HTTP + auth header| mcp["Neo4j MCP server"]
    mcp --> db[("Neo4j<br/>knowledge graph")]
    p2 --> db
    p3 --> db
    p5 -->|Bearer token| aura["Aura Agent"] --> db
    p6 -->|HTTP Query API, read mode| db
    p4 -->|REST| nams[("NAMS<br/>memory graph")]
```

The adapters we would build (a Neo4j vector store and a Memory storage adapter) are listed under [Additional Integration Opportunities](#additional-integration-opportunities); the memory ones are planned in [MEMORY_INTEGRATION.md](./MEMORY_INTEGRATION.md).

## Installation

```bash
npm install @mastra/core @mastra/mcp neo4j-driver zod
# GraphRAG retrieval with OpenAI embeddings
npm install ai @ai-sdk/openai
# Agent memory
npm install @neo4j-labs/agent-memory @neo4j-labs/nams-ai-provider
```

Versions checked: `@mastra/core` 1.85.0, `@mastra/mcp` 2.10.0, `ai` 7, `@ai-sdk/openai` 4, `@neo4j-labs/agent-memory` 0.6.0, `@neo4j-labs/nams-ai-provider` 0.5.0. Node.js 22 or newer. The runnable project is on `@mastra/core` 1.87.0 with `@mastra/docker` 0.14.1, and needs neither `@mastra/mcp` nor `neo4j-driver`.

## Dataset Setup

All examples use the public, read-only Company News Knowledge Graph:

```dotenv
NEO4J_URI="neo4j+s://demo.neo4jlabs.com:7687"
NEO4J_USERNAME="companies"
NEO4J_PASSWORD="companies"
NEO4J_DATABASE="companies"

OPENAI_API_KEY="sk-..."       # model and query embeddings
NAMS_API_KEY="..."            # extension point 4 only
MCP_URL="http://localhost:8000/mcp"
NEO4J_HTTP_URL="https://demo.neo4jlabs.com:7473"   # extension point 6 (HTTP Query API)
```

Relationships in this graph, read from the database on 2026-12-08: an `Organization` has `IN_CITY` (to `City`, which is `IN_COUNTRY`), `HAS_CATEGORY` (to `IndustryCategory`), `HAS_CEO` and `HAS_BOARD_MEMBER` (to `Person`), `HAS_COMPETITOR`, `HAS_SUBSIDIARY`, `HAS_SUPPLIER` and `HAS_INVESTOR`. An `Article` `MENTIONS` organizations and `HAS_CHUNK`. Organization names repeat (nine `Siemens` nodes), so pick one by how connected it is.

Indexes used below: `news` (vector, 1,536 dimensions, `Chunk.embedding`, built with OpenAI `text-embedding-ada-002`), `news_fulltext` (full-text on `Chunk.text`) and `entity` (full-text on `Person.name` and `Organization.name`). Query embeddings must come from the same model as the index.

## Extension Points

### 1. MCP Integration

`MCPClient` connects to the [Neo4j MCP server](https://github.com/neo4j/mcp) over Streamable HTTP. Credentials go in `requestInit.headers`. `listTools()` returns the server's tools prefixed with the server name (`neo4j_get-schema`, `neo4j_read-cypher`, …).

```ts
import { Agent } from '@mastra/core/agent';
import { MCPClient } from '@mastra/mcp';

const basic = Buffer.from(`${process.env.NEO4J_USERNAME}:${process.env.NEO4J_PASSWORD}`).toString('base64');

const mcp = new MCPClient({
  id: 'neo4j-mcp',
  servers: {
    neo4j: {
      url: new URL(process.env.MCP_URL ?? 'http://localhost:8000/mcp'),
      requestInit: { headers: { Authorization: `Basic ${basic}` } },
    },
  },
});

const agent = new Agent({
  id: 'neo4j-explorer',
  name: 'Neo4j explorer',
  instructions: 'You answer questions from a Neo4j graph. Call get-schema before writing Cypher.',
  model: 'openai/gpt-5.6-luna',
  tools: await mcp.listTools(),
});

const { text } = await agent.generate('How many organizations are in the database?');
await mcp.disconnect();
```

Start the MCP server in HTTP mode, read-only:

```bash
NEO4J_URI="neo4j+s://demo.neo4jlabs.com:7687" NEO4J_DATABASE="companies" \
NEO4J_TRANSPORT_MODE="http" NEO4J_MCP_HTTP_PORT="8000" NEO4J_READ_ONLY="true" \
uvx neo4j-mcp-server
```

**When to use:** Start here. The agent explores the schema and writes its own Cypher.

---

### 2. Direct Neo4j Integration (custom tools)

For fixed, reviewed queries, wrap the Neo4j driver in `createTool`. The model supplies only the parameters, never the Cypher. Custom tools and MCP tools can be merged in one `tools` object.

```ts
import { createTool } from '@mastra/core/tools';
import neo4j from 'neo4j-driver';
import { z } from 'zod';

const driver = neo4j.driver(
  process.env.NEO4J_URI!,
  neo4j.auth.basic(process.env.NEO4J_USERNAME!, process.env.NEO4J_PASSWORD!),
  { disableLosslessIntegers: true },
);
const db = { database: process.env.NEO4J_DATABASE };

export const companyProfile = createTool({
  id: 'company-profile',
  description: 'Cities, industries, CEO and board of an organization, by exact name.',
  inputSchema: z.object({ company: z.string() }),
  execute: async ({ company }) => {
    const { records } = await driver.executeQuery(
      // names repeat, so take the best-connected match
      `MATCH (o:Organization {name: $company})
       WITH o ORDER BY COUNT { (o)--() } DESC LIMIT 1
       RETURN o.name AS name,
              [(o)-[:IN_CITY]->(c:City) | c.name] AS cities,
              [(o)-[:HAS_CATEGORY]->(i:IndustryCategory) | i.name] AS industries,
              [(o)-[:HAS_CEO]->(p:Person) | p.name] AS ceos,
              [(o)-[:HAS_BOARD_MEMBER]->(p:Person) | p.name][..10] AS board`,
      { company }, db,
    );
    return records[0]?.toObject() ?? null;
  },
});

// tools: { ...(await mcp.listTools()), companyProfile }
```

**When to use:** Precise, auditable queries, or anything the model should not write itself.

---

### 3. GraphRAG Retrieval

GraphRAG works from TypeScript today with `neo4j-driver` and plain Cypher. Only the helper library, [`neo4j-graphrag`](https://neo4j.com/docs/neo4j-graphrag-python/current/), is Python-only, and no TypeScript port is published on npm. Its retrievers run Cypher against Neo4j's vector and full-text indexes, so the same queries work as Mastra tools. This is the `VectorCypherRetriever` pattern: vector search over chunks, then continue into the graph from each hit, so a result comes back with its article and the companies it mentions.

```ts
import { createTool } from '@mastra/core/tools';
import { embed } from 'ai';
import { openai } from '@ai-sdk/openai';
import { z } from 'zod';

export const searchNews = createTool({
  id: 'search-news-with-context',
  description: 'Search news by meaning. Returns chunk text, article title and companies mentioned.',
  inputSchema: z.object({ question: z.string() }),
  execute: async ({ question }) => {
    const { embedding } = await embed({ model: openai.embedding('text-embedding-ada-002'), value: question });
    const { records } = await driver.executeQuery(
      `CALL db.index.vector.queryNodes('news', 5, $embedding) YIELD node AS chunk, score
       MATCH (article:Article)-[:HAS_CHUNK]->(chunk)
       OPTIONAL MATCH (article)-[:MENTIONS]->(org:Organization)
       RETURN chunk.text AS text, article.title AS title,
              collect(DISTINCT org.name)[..5] AS companies, score`,
      { embedding }, db,
    );
    return records.map((r) => r.toObject());
  },
});
```

**Hybrid search** (`HybridCypherRetriever`) adds the full-text index, so exact names and tickers match even when the embedding misses them. Scores from each index are normalised to their best hit and merged:

```cypher
CALL () {
  CALL db.index.vector.queryNodes('news', $k, $embedding) YIELD node, score
  WITH collect({node: node, score: score}) AS hits, max(score) AS top
  UNWIND hits AS h RETURN h.node AS node, h.score / top AS score
  UNION
  CALL db.index.fulltext.queryNodes('news_fulltext', $text, {limit: $k}) YIELD node, score
  WITH collect({node: node, score: score}) AS hits, max(score) AS top
  UNWIND hits AS h RETURN h.node AS node, h.score / top AS score
}
WITH node AS chunk, max(score) AS score ORDER BY score DESC LIMIT $k
MATCH (article:Article)-[:HAS_CHUNK]->(chunk)
OPTIONAL MATCH (article)-[:MENTIONS]->(org:Organization)
RETURN chunk.text AS text, article.title AS title,
       collect(DISTINCT org.name)[..5] AS companies, score
```

Pass `k` as `neo4j.int(5)`: the driver sends a plain JavaScript number as a float, and `LIMIT` needs an integer.

**How this differs from Mastra's own GraphRAG.** `createGraphRAGTool` in `@mastra/rag` builds a graph in memory from the chunks one vector query returns, links chunks whose embeddings are similar, re-ranks them with a random walk, and discards the graph after the request. The graph here is stored, its edges are real relationships (`MENTIONS`, `HAS_CATEGORY`, `HAS_COMPETITOR`), and one query can follow them several hops. A `Neo4jVector` store would make Neo4j usable inside Mastra's own RAG tools too; see [Additional Integration Opportunities](#additional-integration-opportunities).

**When to use:** Questions about unstructured text (news, documents, tickets) where the answer depends on what each passage is connected to.

---

### 4. Agent Memory: Neo4j Agent Memory (NAMS)

[NAMS](https://neo4j.com/labs/agent-memory/) is a hosted memory service backed by Neo4j. It stores conversations, extracts entities and relationships from them on the server into a per-user graph, and recalls them later. No published package makes NAMS a Mastra `Memory` backend yet. There are three ways to use it from Mastra today.

#### a) `NamsMemory` on the agent's `memory` (in the runnable project)

A subclass of Mastra's `MastraMemory`, written in the runnable project ([nams-memory.ts](./neo4j-workspace-skills/src/memory/nams-memory.ts)), not published as a package. It goes where Mastra expects memory:

```ts
const agent = new Agent({
  id: 'neo4j-graph-local',
  instructions,
  model: openai('gpt-5.6-luna'),   // plain model, no wrapper
  memory: namsMemory(),            // NamsMemory; undefined without NAMS_API_KEY
  workspace,
});
```

A Mastra thread is a NAMS conversation and the resource id is the NAMS user. On each turn one processor loads the thread's last 20 messages and what NAMS recalls about the user, and afterwards saves the user's text and the final answer. Because it is the agent's memory, Mastra Studio shows memory as enabled and lists the user's NAMS conversations as threads.

It does not go through Mastra's storage adapter interface, so it is not a general `Memory` replacement: no working memory, no semantic recall, no stored tool calls, and thread renames are not saved (NAMS has no update call).

**Run status (2026-12-08).** `npm run check:memory` passes in the local and Docker sandboxes: a fact stated in one process is recalled in a new process and thread. A second turn in the same thread answers from the history loaded from NAMS. With NAMS unreachable or the key rejected, the agent logs one line per failed call and still answers.

#### b) Model middleware

`@mastra/core` takes an AI SDK model as `model`. `nams-ai-provider` wraps an AI SDK v7 model so that every call first adds what NAMS recalls for this user and afterwards saves the turn. Mastra sees an ordinary model.

```ts
import { Agent } from '@mastra/core/agent';
import { openai } from '@ai-sdk/openai';
import { createNams } from '@neo4j-labs/nams-ai-provider';

const nams = createNams({ apiKey: process.env.NAMS_API_KEY! });

const agent = new Agent({
  id: 'industry-research',
  name: 'Industry research',
  instructions: 'Research companies using the Neo4j tools.',
  model: nams.wrap(openai('gpt-5.6-luna'), { userId: 'user-1' }),
  tools: { companyProfile, searchNews },
});
```

`userId` is the memory boundary. Set it from your authenticated user, not from anything the model or request body supplies. In a server, make `model` a function of the request context, so each request gets its own user.

**Run status (2026-12-08).** The runnable project used this until it moved to `NamsMemory` the same day. The wrapped model ran inside Mastra and remembered across sessions, and the agent kept answering when NAMS failed. Mastra Studio does not list it as agent memory, because its Memory panel only recognises a memory on the agent's `memory` setting.

Don't also give the agent a Mastra `memory` with `lastMessages`, or the same history is added twice.

#### c) `Neo4jMastraMemory` thread adapter

`@neo4j-labs/agent-memory` 0.6.0 ships a thin adapter in Mastra's vocabulary. A thread is a NAMS conversation and `resourceId` becomes the NAMS `userId`. Your code loads history before the call and saves the turn after it:

```ts
import { MemoryClient } from '@neo4j-labs/agent-memory';
import { Neo4jMastraMemory, type MastraMemoryMessage } from '@neo4j-labs/agent-memory/integrations/mastra';

// Mastra needs a literal role per message, not the union
const toMastra = (m: MastraMemoryMessage) =>
  m.role === 'assistant' ? { role: 'assistant' as const, content: m.content }
  : m.role === 'system' ? { role: 'system' as const, content: m.content }
  : { role: 'user' as const, content: m.content };

const memory = new Neo4jMastraMemory(new MemoryClient({ apiKey: process.env.NAMS_API_KEY! }));

const thread = await memory.createThread({ resourceId: 'user-1', title: 'Battery suppliers' });
const history = await memory.getMessages(thread.id, { limit: 20 });

const result = await agent.generate([
  ...history.map(toMastra),
  { role: 'user', content: userInput },
]);

await memory.saveMessage({ threadId: thread.id, role: 'user', content: userInput });
await memory.saveMessage({ threadId: thread.id, role: 'assistant', content: result.text });
```

Here `agent` is a plain Mastra agent with an unwrapped model. This snippet typechecks but is not part of the runnable project. Saved threads are real NAMS conversations, so entity extraction and `client.shortTerm.getContext(thread.id)` apply to them. A new thread with the same `resourceId` does not load earlier threads; pass the earlier thread id to `getMessages` yourself.

It cannot be passed to `new Agent({ memory })` or `new Memory({ storage })`. A full Mastra storage adapter needs `listMessagesById` and `updateMessages`, which NAMS does not provide yet. See mode E in [MEMORY_INTEGRATION.md](./MEMORY_INTEGRATION.md#4-memory-modes-for-mastra).

**Which one?** Use `NamsMemory` when you want Mastra threads, Studio and the `memory` option to work; copy the class from the runnable project. Use middleware for memory in one line with only published packages. Use the thread adapter when you want to decide what is loaded and saved, or to write Mastra conversations into NAMS from code outside the agent.

---

### 5. Hosted Aura Agents

An [Aura Agent](https://neo4j.com/docs/aura/aura-agent/) is configured and hosted in the Aura Console and exposed over MCP. To Mastra it is one more MCP server, with a Bearer token instead of Basic auth. The local agent calls it for graph questions and gets an answer back rather than rows.

```ts
const aura = new MCPClient({
  id: 'aura-agent',
  servers: {
    aura: {
      url: new URL(process.env.AURA_AGENT_MCP_URL!),
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    },
  },
});
```

Get `token` from `https://mcp.neo4j.io/oauth/token` with client credentials. That endpoint allows 15 requests per hour per client, so cache each token for its full `expires_in`.

---

### 6. Workspace skills in a sandbox

Instead of Neo4j tools in TypeScript, give any agent a [Mastra Workspace](https://mastra.ai/docs/sandbox/overview) with the `neo4j-cypher` skill. The agent reads `SKILL.md` and runs the skill's dependency-free scripts (schema, read-only Cypher over the HTTP Query API) in a `LocalSandbox` or a Docker container. Runnable project: [neo4j-workspace-skills/](./neo4j-workspace-skills/). The same agent has NAMS memory through the model middleware (section 4a), which runs on the host and stays out of the sandbox.

```ts
const workspace = new Workspace({
  filesystem: new LocalFilesystem({ basePath: './workspace', readOnly: true }),
  sandbox: new DockerSandbox({ image: 'node:22-slim', env: { NEO4J_HTTP_URL, NEO4J_USERNAME, NEO4J_PASSWORD, NEO4J_DATABASE } }),
  skills: ['skills'],
});
```

**When to use:** You want one generic agent that picks up Neo4j from a skill, with the commands it runs kept in a container that holds only the Neo4j settings. The model writes the Cypher, so use a read-only database user.

## MCP Authentication

**Supported Mechanisms:**

✅ **API keys / static headers**: any header in `requestInit.headers`

✅ **Basic auth**: self-hosted Neo4j MCP server in HTTP mode, Neo4j credentials sent per request

✅ **Bearer tokens (OAuth 2.1)**: Aura Agents and hosted MCP endpoints. Fetch and refresh the token yourself

**Key Characteristics:**
- Headers are fixed when the `MCPClient` is created. For per-user credentials, Mastra's `listToolsets()` passes toolsets per request to `generate()`.
- When you run `neo4j-mcp-server` in HTTP mode, don't put `NEO4J_USERNAME` / `NEO4J_PASSWORD` in the server's environment. Send them only from the client.
- A 401 usually means the wrong scheme (Basic against an OAuth endpoint), not wrong credentials.

## Challenges and Gaps

| Area | Detail |
|------|--------|
| **No Neo4j adapters in Mastra** | No Neo4j vector store and no Neo4j storage adapter. Mastra keeps new adapters out of its monorepo ([#3465](https://github.com/mastra-ai/mastra/issues/3465)), so they have to be published separately |
| **GraphRAG is Python-only** | `neo4j-graphrag` has no TypeScript package; the retrievers here are hand-written Cypher |
| **A NAMS key belongs to one workspace** | `workspaceId` must be the key's own workspace or left out; another workspace's id is answered with `403 this key is bound to a different workspace` |
| **No published NAMS memory for Mastra** | `NamsMemory`, the NAMS processor and the memory tools in the runnable project are not a package. A storage adapter on NAMS is blocked by missing `listMessagesById` and `updateMessages` |
| **AI SDK v7 tools** | Mastra's `ToolsInput` types accept AI SDK v4/v5 tools. NAMS tools mode (`toolsWithMcp()`) returns AI SDK v7 tools, which need a cast or a `createTool` wrapper |
| **One NAMS writer per agent** | Use `NamsMemory`, the NAMS processor or the middleware, not two of them: each saves the turn, so it would be stored twice |
| **Embedding model** | The demo `news` index was built with `text-embedding-ada-002`; other models return poor matches against it |
| **Integer parameters** | Pass `LIMIT` and `topK` values as `neo4j.int(n)` |
| **Edge runtimes** | The Neo4j driver needs a long-lived TCP connection; run Mastra on the Node.js runtime |

## Additional Integration Opportunities

What we would build next. Items 3 and 4 are planned in **[MEMORY_INTEGRATION.md](./MEMORY_INTEGRATION.md)**; there is no written plan for the retrieval items yet.

1. **`Neo4jVector`**: a `MastraVector` with an optional retrieval query, so Neo4j works in `createVectorQueryTool`, `createGraphRAGTool` and semantic recall.
2. **A persistent graph behind `createGraphRAGTool`**, replacing the similarity graph rebuilt in memory on every request.
3. **A Neo4j storage adapter for Mastra Memory**, on a Neo4j database directly, or on NAMS once the API gaps are closed.
4. **Publishing the NAMS processor and memory tools.** Both are built in the runnable project and run beside Mastra's own memory, for any model provider. They are not a package yet.
5. **The experimental `knowledge` storage domain**: pages, notes and links are a graph.

## Status

- ✅ MCP through `MCPClient` (standard HTTP MCP, typechecked)
- ✅ Custom tools with `neo4j-driver` (typechecked)
- ✅ Vector and hybrid retrieval with graph traversal (Cypher run against the demo database)
- ✅ `Neo4jMastraMemory` thread adapter, shipped in `@neo4j-labs/agent-memory` 0.6.0 (typechecked, not run here)
- ✅ `NamsMemory` as the agent's Mastra memory: stores and recalls across sessions on the sandbox agent, with NAMS conversations as Studio threads ([neo4j-workspace-skills/](./neo4j-workspace-skills/))
- ✅ NAMS middleware as a Mastra model: ran live on the same agent before it moved to `NamsMemory`; not visible in Studio's Memory panel
- ✅ NAMS processor beside Mastra's own `Memory`, with Observational Memory on: recall across sessions, each turn saved once ([neo4j-workspace-skills/](./neo4j-workspace-skills/), `NAMS_MODE=processors`)
- ✅ Memory tools built with `createTool`: `memory-search`, `memory-remember`, `memory-graph` (a read-only Cypher query over the user's memory graph)
- ⚠️ `companies` ontology for NAMS, with the labels of the companies graph: compared and previewed live; the switch that activates it has not been run on the workspace
- ⚠️ NAMS tools mode from `nams-ai-provider` (`toolsWithMcp()`): AI SDK v7 tool types need a cast. The tools above do not use it
- ✅ `neo4j-cypher` workspace skill, run by an agent in local and Docker sandboxes ([neo4j-workspace-skills/](./neo4j-workspace-skills/))
- ❌ Neo4j vector store, Mastra Memory storage adapter, NAMS processors (proposed)
- 🔄 Runnable examples for extension points 1, 2, 3 and 5 (only 4a and 6 have one)

## Resources

- [Mastra Documentation](https://mastra.ai/docs)
- [Mastra — MCP](https://mastra.ai/docs/connections/mcp) · [Tools](https://mastra.ai/docs/agents/tools) · [Memory](https://mastra.ai/docs/memory/overview) · [Processors](https://mastra.ai/docs/agents/processors)
- [Mastra — GraphRAG guide](https://mastra.ai/reference/rag/graph-rag-guide) · [`createGraphRAGTool`](https://mastra.ai/reference/tools/graph-rag-tool)
- [Mastra — Agent memory article](https://mastra.ai/articles/agent-memory)
- [Neo4j Agent Memory — Mastra how-to](https://neo4j.com/labs/agent-memory/how-to/typescript/mastra/) · [API reference (`integrations/mastra`)](https://neo4j.com/labs/agent-memory/_attachments/api/typescript/modules/integrations_mastra.html)
- [`@neo4j-labs/agent-memory`](https://www.npmjs.com/package/@neo4j-labs/agent-memory) and [`@neo4j-labs/nams-ai-provider`](https://www.npmjs.com/package/@neo4j-labs/nams-ai-provider)
- [NODES 2026 — Building an AI Customer Support Agent with Mastra & Neo4j](https://neo4j.com/nodes/agenda/building-an-ai-customer-support-agent-with-mastra-neo4j/)
- [Neo4j MCP Server](https://github.com/neo4j/mcp) · [neo4j-graphrag for Python](https://neo4j.com/docs/neo4j-graphrag-python/current/) · [Neo4j JavaScript Driver](https://neo4j.com/docs/javascript-manual/current/)
- Demo database: `neo4j+s://demo.neo4jlabs.com:7687` (companies/companies)
