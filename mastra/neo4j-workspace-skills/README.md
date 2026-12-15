# Neo4j skills and NAMS memory for Mastra Workspaces

A Neo4j skill that any Mastra agent can use through a [Workspace](https://mastra.ai/docs/sandbox/overview), with no Neo4j code in the agent. The agent reads `SKILL.md`, then runs the skill's scripts in a sandbox: on the host (`LocalSandbox`) or in a Docker container (`@mastra/docker`).

The same agent gets its memory from [NAMS](https://memory.neo4jlabs.com) (Neo4j Agent Memory). NAMS attaches in one of two ways, chosen with `NAMS_MODE`:

- `memory` (default): NAMS is the agent's Mastra `memory`. A thread is a NAMS conversation, and each turn recalls what NAMS knows about the user and saves the turn. See [Memory](#memory-nams).
- `processors`: Mastra's own `Memory` keeps the thread, and a NAMS processor beside it adds long-term recall and saves each turn. See [Beside Mastra's own memory](#beside-mastras-own-memory-nams_modeprocessors).

In both modes the agent has three [memory tools](#memory-tools), and NAMS can extract with a [companies ontology](#domain-ontology) that uses the labels of the companies graph.

```
skills/neo4j-cypher/
  SKILL.md                            when to use it, steps, errors
  scripts/schema.mjs                  node labels + properties, relationship patterns
  scripts/query.mjs                   one read-only Cypher statement with parameters
  scripts/neo4j.mjs                   shared: Query API call, result shaping, output cap
  references/cypher-patterns.md       duplicate names, counting, paths, optional parts
src/workspace.ts                      Workspace = read-only filesystem + sandbox + skills
src/memory/nams-memory.ts             NamsMemory: a Mastra memory class kept in NAMS
src/memory/processors.ts              the NAMS processor: recall before the model, save after
src/memory/tools.ts                   memory-search, memory-remember, memory-graph
src/memory/conversations.ts           which NAMS conversation belongs to which Mastra thread
src/memory/mastra.ts                  Mastra's own Memory on LibSQL, for NAMS_MODE=processors
src/memory/ontology.ts                the companies ontology, and the switch between it and nams-default
src/memory/reasoning.ts               each turn saved as a NAMS reasoning trace
src/memory/rest.ts                    NAMS REST calls the SDK does not cover
src/memory/nams.ts                    the NAMS memory, processor and tools, off without a key
src/memory/scope.ts                   scripts: user and thread into Mastra's request context
src/memory/health.ts                  check:nams: key, workspace database, extraction worker
src/mastra/agents/graph-agents.ts     one agent per sandbox, same instructions
src/mastra/index.ts                   both agents, the Studio user, in-memory traces
```

## Architecture

What the code in this folder builds.

```mermaid
flowchart LR
    studio(["Mastra Studio"]) --> server
    cli(["npm run ask · chat"]) --> agent

    subgraph host["Host process"]
        direction LR
        server["Mastra server<br/>every request runs as NAMS_USER_ID"] --> agent
        agent["Agent<br/>neo4j-graph-local · neo4j-graph-docker"]
        agent --> model["Model<br/>openai(...)"]
        agent --> memory["memory: NamsMemory<br/>threads, history, recall, save, reasoning"]
        agent --> ws["Workspace<br/>read-only files + neo4j-cypher skill"]
    end

    subgraph sandbox["Sandbox: LocalSandbox or Docker container"]
        scripts["schema.mjs · query.mjs<br/>gets the Neo4j settings only"]
    end

    ws -->|execute_command| scripts
    scripts -->|HTTP Query API, read mode| kg[("Neo4j<br/>companies graph")]
    memory -->|REST| nams[("NAMS<br/>conversations · entities · reasoning traces")]
    model -->|HTTPS| llm(["OpenAI API"])
```

- The scripts build the agent themselves and pass the user and thread; Studio goes through the Mastra server, which sets the user.
- The model, the memory and both API keys stay in the host process. The sandbox only runs the skill's scripts.
- With `LocalSandbox` the scripts run as child processes on the host, so the sandbox box is a real boundary only with Docker.

One turn:

```mermaid
sequenceDiagram
    participant U as User (Studio or script)
    participant A as Mastra agent
    participant M as NamsMemory
    participant N as NAMS
    participant L as OpenAI model
    participant S as Sandbox (schema.mjs, query.mjs)
    participant G as Neo4j graph

    U->>A: message, thread, resource
    A->>M: look up the thread
    M->>N: find its conversation
    A->>M: processInput
    M->>N: create the conversation (first message of a thread)
    M->>N: last 20 messages, search memory for this user
    M-->>A: history and a system message with the memory
    loop until the model answers
        A->>L: prompt
        L-->>A: tool call or answer
        opt tool call
            A->>S: execute_command with a skill script
            S->>G: read-only Cypher over the HTTP Query API
            G-->>S: rows
            S-->>A: result
        end
    end
    A->>M: processOutputResult
    M->>N: save the user's text and the final answer
    A-->>U: answer
    M-)N: reasoning trace with steps and tool calls (background)
```

When streaming, the answer text reaches the user as the model writes it; the save still happens once, at the end. The `skill` tool is not in the diagram: it only reads `SKILL.md` from the workspace files on the host, and `execute_command` is the call that runs in the sandbox.

## How it works

```ts
new Agent({
  model, instructions,
  workspace: new Workspace({
    filesystem: new LocalFilesystem({ basePath: workspaceDir, readOnly: true }),
    sandbox: new DockerSandbox({ image: 'node:22-slim', env: neo4jSandboxEnv(), mounts: [/* workspaceDir → /workspace, read-only */] }),
    skills: ['skills'],
  }),
});
```

Mastra lists the skill in the system message and gives the agent `skill`, `skill_read` and `skill_search`, plus `read_file`, `list_files`, `file_stat`, `grep`, `execute_command`, `get_process_output` and `kill_process` (each prefixed `mastra_workspace_`). The read-only filesystem means no write, edit or delete tools. A typical turn:

```
→ skill {"name":"neo4j-cypher"}
→ execute_command node skills/neo4j-cypher/scripts/schema.mjs
→ execute_command node skills/neo4j-cypher/scripts/query.mjs 'MATCH (o:Organization) WHERE toLower(o.name) = toLower($name) ...' '{"name":"Siemens"}'
→ execute_command node skills/neo4j-cypher/scripts/query.mjs 'MATCH (o:Organization {id: $id}) ... HAS_CATEGORY ... HAS_COMPETITOR ...'
```

- **No dependencies in the sandbox.** The scripts call Neo4j's [HTTP Query API](https://neo4j.com/docs/query-api/current/) with `fetch`, so any image with Node 18+ works. Nothing is installed at run time.
- **Read only.** Every statement is sent with `accessMode: "Read"`; the server rejects writes (`Neo.ClientError.Statement.AccessMode`). Use a read-only database user as well.
- **Only the Neo4j settings reach the sandbox.** `LocalSandbox` passes only `PATH` plus the `env` you give it; the Docker container gets only `env`. The OpenAI and NAMS keys stay in the host process. A command can still print the Neo4j password, so give the sandbox a read-only user.
- **Bounded output.** Rows default to 25 (`--limit` up to 200), embedding vectors are shortened to `[384 numbers]`, and output stops at 20,000 characters.
- **Clean skills each start.** On start, `installSkills()` makes `workspace/skills/` match `skills/`. It does nothing when the copy is already current; otherwise it copies into a staging folder and renames it into place, so several processes starting at once (the dev server, `ask`, the test files) don't break each other's copy. The agent's filesystem is read-only and the Docker mount is read-only.

### Sandboxes

| Sandbox | Isolation | Notes |
|---|---|---|
| `local` | None in this codespace (no `bwrap`). Commands run on the host as your user. | Development only. On Linux with bubblewrap, set `isolation: 'bwrap'` and `nativeSandbox.allowNetwork: true`. |
| `docker` | Container, all capabilities dropped, `no-new-privileges`, 512 MB, 128 processes, workspace mounted read-only. | Swap `DockerSandbox` for `E2BSandbox`, `DaytonaSandbox` and others the same way. |

In the Docker sandbox the workspace's default filesystem text names the host path, so the model tried it as `cwd` and lost two calls. `createWorkspace('docker')` replaces that text with the container path. A relative `cwd: "."` also fails there (exit 128).

## Run

```bash
cp .env.example .env               # OPENAI_API_KEY, NAMS_API_KEY; Neo4j defaults to the public companies demo
npm install
npm run check:skill -- --sandbox all   # no model: runs the scripts in each sandbox
npm run ask -- --sandbox docker "Which industries is Siemens in, and who are three of its competitors?"
npm run check:nams                  # 0 ok · 1 key rejected or unreachable · 2 extraction stalled · 3 workspace database failing · 4 memory off
npm run chat -- --sandbox docker --user alice   # a thread NAMS remembers; --thread <id> continues one; lines can be piped in
npm run check:memory                # session 1 states a fact; a new process and thread recalls it
npm run reasoning -- --user alice   # the reasoning steps and tool calls NAMS holds for a thread
npm run ontology -- --preview       # the active ontology against the companies graph; --use companies|default switches
NAMS_MODE=processors npm run check:memory   # the same check with Mastra Memory keeping the thread
npm run dev                         # Studio at http://localhost:4111, both agents listed
npm run typecheck && npm test       # offline
```

### Steps, tool calls, tokens and time

`ask` and `chat` print each tool call as it happens and one line after every answer (Docker sandbox, 2026-12-08):

```
[4 steps · 3 tool calls · 16550 tokens (16341 in, 209 out) · 32.3s]
```

Studio records a trace for every run made through `npm run dev`: one span per model step and tool call, with durations and token usage. The same list is at `GET /api/observability/traces`. Traces are kept in memory and go when the server stops; runs from `ask` and `chat` are separate processes and don't appear there. NAMS stores the messages and what it extracts from them, not tool calls or token counts.

In a codespace, open Studio from the forwarded port (Ports tab → 4111). [src/mastra/index.ts](./src/mastra/index.ts) sets `MASTRA_AUTO_DETECT_URL=true` so Studio calls that address; without it Studio calls `http://localhost:4111` and shows "Failed to load studio".

`check:skill` output (2026-12-08, both sandboxes the same):

```
== docker sandbox
ok   skill discovered: skills/neo4j-cypher
ok   schema.mjs: 1612 chars
ok   query.mjs: {"rowCount":3,"rows":[{"competitor":"Markforged"},{"competitor":"Invensys"},{"competitor":"Tellabs"}]}
ok   write rejected: Neo.ClientError.Statement.AccessMode: Writing in read access mode not allowed. Attempted write to companies
ok   OpenAI and NAMS keys not in sandbox
```

For your own database set `NEO4J_HTTP_URL` (Aura: `https://<instance-id>.databases.neo4j.io`), `NEO4J_USERNAME`, `NEO4J_PASSWORD` and `NEO4J_DATABASE`. The skill reads the schema itself; only the agent instructions mention the demo graph.

Two more optional settings: `OPENAI_MODEL` (default `gpt-5.6-luna`) and `SANDBOX_IMAGE` for the Docker sandbox (default `node:22-slim`; any image with Node 18+ works). In [.env.example](./.env.example) the lines starting with `#` are optional settings showing their defaults; the NAMS ones are explained under [Memory](#memory-nams).

## Memory (NAMS)

A full run of every check, in both modes and both sandboxes, with the Studio API, the memory tools and NAMS failure.

```ts
new Agent({
  model: openai(modelId()),
  memory: namsMemory(),   // undefined without NAMS_API_KEY
  workspace: createWorkspace(kind),
});
```

`namsMemory()` returns a `NamsMemory` ([src/memory/nams-memory.ts](./src/memory/nams-memory.ts)), a subclass of Mastra's `MastraMemory` that keeps everything in NAMS:

| Mastra | NAMS |
|---|---|
| Resource id | User |
| Thread | Conversation. A thread id Mastra chose (Studio makes its own) is kept in the conversation's metadata as `mastraThreadId`; a NAMS conversation id also works as a thread id |
| Thread title | The first 60 characters of the first message, set when the conversation is created |
| Messages | The user's text and the final answer of each turn |

On each turn its one processor does two things:

1. **Before the model:** loads the thread's last 20 messages from NAMS, and searches NAMS for this user (long-term entities, graph relationships, this and earlier conversations) with `retrieveMemories` from `@neo4j-labs/nams-ai-provider`. The hits go into a system message.
2. **After the answer:** saves the user's text and the final answer to the conversation, once. NAMS extracts entities from them on its side. Then it saves the turn as a NAMS reasoning trace ([src/memory/reasoning.ts](./src/memory/reasoning.ts)): one step per model step, with its tool calls and their results. The trace is written in the background, so it does not hold up the answer. `npm run reasoning` prints it.

The model is a plain AI SDK model with no wrapper.

| Setting | Meaning |
|---|---|
| `NAMS_API_KEY` | Turns memory on. Without it the agent runs with no memory. |
| `NAMS_WORKSPACE_ID` | Optional. Leave blank to use the key's own workspace. A key works only for the workspace it was created in; another workspace's id gets `403 this key is bound to a different workspace`. |
| `NAMS_ENDPOINT` | Optional, defaults to `https://memory.neo4jlabs.com/v1`. |
| `NAMS_USER_ID` | User for the scripts and for every Studio request (`mastra-demo-user` by default). |
| `NAMS_MEMORY=off` | Turns memory off while keeping the key. |
| `NAMS_MODE` | `memory` (default): NAMS is the agent's memory. `processors`: Mastra `Memory` keeps the thread and NAMS runs beside it. |
| `MASTRA_OM=on` | With `NAMS_MODE=processors`: turns on Mastra's Observational Memory. `MASTRA_OM_TOKENS` sets its message threshold (default 30000). |
| `MASTRA_MEMORY_DB` | With `NAMS_MODE=processors`: absolute path of the LibSQL file for Mastra's memory. Default `mastra-memory.db` in this folder. |

- **Whose memory.** The user is Mastra's resource id and the conversation is its thread, set by the server or the calling script, never by the model. The scripts put both in the request context (`mastra__resourceId`, `mastra__threadId`); Mastra requires them together, so `ask` and `chat` start a new thread unless you pass `--thread`. The dev server sets the resource to `NAMS_USER_ID` on every request ([src/mastra/index.ts](./src/mastra/index.ts)), which stands in for sign-in: Studio and the scripts share one memory.
- **Nothing in the sandbox.** Memory runs in the host process. The sandbox gets no NAMS setting, and `check:skill` verifies that.
- **NAMS down ≠ agent down.** A failed NAMS call logs one `[nams] ...` line and the agent answers without memory. Run live with an unreachable endpoint and with a rejected key: both logged `[nams] thread lookup failed` and `[nams] recall failed, answering without memory`, then answered.
- **What NAMS can't do.** It has no update call, so renaming a thread is not stored. Tool calls are not stored as messages: reopening a thread shows the text of each turn, and the calls are in the reasoning trace. Thread lists and lookups read the latest 100 conversations. Mastra working memory and semantic recall are off, because NAMS does that part itself.

### Status on 2026-12-08: stores and recalls

`npm run check:nams` prints `NAMS ok: extraction worker active (processing)`. `npm run check:memory` passes in both sandboxes (Docker shown):

```
ok   NAMS: extraction worker active (done)
session 1 › Got it — you work at **Nordwind Turbines in Aarhus** as a **supply chain analyst**. [1 steps · 0 tool calls · 3413 tokens (3330 in, 83 out) · 9.3s]
session 2 › Nordwind Turbines [1 steps · 0 tool calls · 3518 tokens (3509 in, 9 out) · 10.7s]
ok   NAMS holds 2 conversation(s) for check-memory-1796726318082
ok   session 2 recalled the fact from session 1
```

Each session is its own process and its own thread, so the answer in session 2 comes from long-term memory, not from the thread's history. A second turn in the same thread was also checked: it answered from the history loaded from NAMS. `--keep` leaves the conversations in NAMS so you can open them on the dashboard.

If `check:nams` fails, the line says why:

| Output | Cause |
|---|---|
| `NAMS database: workspace …: the workspace's external database failed the request` (exit 3) | The workspace keeps memory in an external Neo4j database that NAMS can't reach. Fix it on the workspace's Database page. |
| `NAMS auth: 403 this key is bound to a different workspace` (exit 1) | `NAMS_WORKSPACE_ID` is not the key's workspace. Use a key created in that workspace, or leave the id blank. |
| `NAMS stalled: probe still pending` (exit 2) | The extraction worker is not picking up messages. Messages are stored; entities are not extracted yet. |

Both of the first two were seen on 2026-12-08 before a key from the right workspace was used. That was with the earlier model wrapper: while NAMS was failing, the agent kept answering from the graph and logged `[nams] resolveConversation failed: 424 external_database_error`.

### Memory in Studio

Studio sees the memory, because it is on the agent's `memory` setting. Checked against the running dev server on 2026-12-08:

- `GET /api/memory/status?agentId=neo4j-graph-local` returns `{"result":true}`.
- The thread list is the user's NAMS conversations, including ones made by `npm run chat` and `npm run ask`, with their titles.
- Opening a thread loads its messages from NAMS.
- A message sent the way Studio sends it (`POST /api/agents/:id/send-message`) created a conversation for a new thread, and a second message in that thread was answered from the first. NAMS stored the plain text the user typed.

After the processor and tools were added, the status, thread list and message calls were run again against a fresh dev server with the same results, and the agent listed the three memory tools. These were API calls, not clicks in the Studio UI. Conversations saved before this change have no title, so Studio lists them without one.

### Beside Mastra's own memory (`NAMS_MODE=processors`)

```ts
const nams = namsProcessor();   // undefined without NAMS_API_KEY

new Agent({
  model: openai(modelId()),
  memory: mastraMemory(),       // Mastra's Memory on LibSQL: thread history, Observational Memory if on
  inputProcessors: [nams],
  outputProcessors: [nams],
  tools: namsTools(),
  workspace: createWorkspace(kind),
});
```

Mastra's `Memory` is untouched: it stores the thread, with tool calls, and loads its history. The NAMS processor ([src/memory/processors.ts](./src/memory/processors.ts)) is the same one `NamsMemory` uses, without the history part. Before the model it adds what NAMS recalls about the user as a system message. After the answer it saves the user's text and the final answer to NAMS, once, and the reasoning trace. So the thread lives in Mastra, and the long-term graph of the user lives in NAMS.

Checked live on 2026-12-08:

- `NAMS_MODE=processors npm run check:memory` passes: a new process and thread recalled the fact from session 1.
- After two turns in one thread, Mastra's LibSQL file held the thread with 4 messages (tool calls included), and NAMS held one conversation with each turn once plus the fact the agent chose to remember.
- With `MASTRA_OM=on MASTRA_OM_TOKENS=1500`, three turns in one thread produced an Observational Memory record for the thread in `mastra_observational_memory`, and NAMS held the same three turns (6 messages).

Use one mode, not both: `NamsMemory` and the processor each save the turn, so together NAMS would hold it twice.

### Memory tools

`namsTools()` ([src/memory/tools.ts](./src/memory/tools.ts)) gives the agent three tools in both modes. The user always comes from the request, never from the tool's input.

| Tool | What it does | NAMS call |
|---|---|---|
| `memory-search` | Searches this user's earlier sessions when the recalled memory does not cover the question | `retrieveMemories` from `@neo4j-labs/nams-ai-provider` |
| `memory-remember` | Saves one durable fact about the user as a sentence. NAMS extracts entities and relationships from it in the background | Adds a `Remembered: …` message to the thread's conversation |
| `memory-graph` | Lists the people, companies, places and topics from this user's conversations, how often each came up and how they connect | One read-only Cypher query through `POST /v1/query` |

`memory-graph` only returns entities that a conversation of this user mentions, and only relationships between two such entities. Extracted entities carry no user id in NAMS (seen 2026-12-08), so the query starts from the user's `Conversation` nodes.

Run live on 2026-12-08, in a new thread for a user whose earlier thread said "I cover EV battery suppliers for a fund in Munich. I am looking at Siemens and its competitor ABB":

```
== local sandbox · memory on: Which companies and topics have come up in my earlier conversations, and how are they connected? Then tell me one more competitor of the main company from the companies graph.
  → skill {"name":"neo4j-cypher"}
  → memoryGraph {"entity":""}
  → mastra_workspace_execute_command … schema.mjs
  → mastra_workspace_execute_command … MATCH (o:Organization {name: $name})-[:HAS_COMPETITOR]-(c:Organization) …

From your earlier conversations, these companies and topics came up: Siemens, ABB, EV battery suppliers, EV, Munich, your fund.
In the companies graph, another Siemens competitor is Schneider Electric.
[6 steps · 6 tool calls · 34139 tokens (33117 in, 1022 out) · 54.1s]
```

The answer is shortened here. The agent took the company from the memory graph and the new competitor from the companies graph. Afterwards the memory graph also held `Schneider Electric`, linked to `Siemens`: what the agent found in the companies graph became part of the user's memory.

A tool that fails returns an error the model can read (`Long-term memory is unavailable right now…`) and logs one `[nams] …` line.

### Domain ontology

NAMS extracts entities and relationships with the workspace's active ontology. The default, `nams-default`, is general and software-flavoured (`SoftwareTool`, `API`, `Database`, `Framework`, …). [src/memory/ontology.ts](./src/memory/ontology.ts) defines a `companies` ontology whose entity types and relationship types are the labels and relationship types of the companies graph, plus three that describe the user (`WORKS_FOR`, and `INTERESTED_IN` to an organization or an industry).

```bash
npm run ontology                       # which ontology is active, and how it lines up with the companies graph
npm run ontology -- --preview "text"   # what NAMS would extract from the text with each ontology; nothing is saved
npm run ontology -- --use companies    # switch the workspace to the companies ontology (creates it the first time)
npm run ontology -- --use default      # switch back to nams-default
npm run ontology -- --use companies --update   # after editing ontology.ts: save a new revision, then switch
```

`--use` changes the workspace for everything that writes to it. New messages are extracted with the active ontology; entities already stored keep their types. Both ontologies stay in the workspace, and `--use` only moves the active one.

`npm run ontology -- --preview`, run on 2026-12-08 against the live companies graph and NAMS (shortened):

```
Active ontology "nams-default" against the companies graph
  labels also in the graph         2 of 13: Person, Organization
  relationships also in the graph  0 of 14

Companies ontology (in this repo, not active) against the companies graph
  labels also in the graph         5 of 5: Organization, Person, City, Country, IndustryCategory
  relationships also in the graph  12 of 15
  only in memory         (:Person)-[:WORKS_FOR]->(:Organization), (:Person)-[:INTERESTED_IN]->(:Organization), (:Person)-[:INTERESTED_IN]->(:IndustryCategory)
  only in the graph      :Article, :Chunk, :Fewshot, (:Article)-[:HAS_CHUNK]->(:Chunk), (:Article)-[:MENTIONS]->(:Organization)

Text: I cover EV battery suppliers for a fund in Munich. Siemens is headquartered in Munich, Germany and competes with ABB. Roland Busch is the CEO of Siemens.

Extracted with the active ontology (nams-default); nothing is saved
  entities       concept:EV, location:Munich, location:Germany, organization:Siemens, organization:ABB, person:Roland Busch
  relationships  (Roland Busch)-[WORKS_AT]->(Siemens), (Siemens)-[FOUNDED_BY]->(Roland Busch), (Munich)-[LOCATED_IN]->(Germany), (Siemens)-[HEADQUARTERED_IN]->(Munich), (Siemens)-[COMPETES_WITH]->(ABB)

Extracted with the companies ontology; nothing is saved
  entities       industrycategory:EV battery, organization:Siemens, organization:ABB, person:Roland Busch, city:Munich, country:Germany
  relationships  (Roland Busch)-[HAS_CEO]->(Siemens), (Roland Busch)-[HAS_CATEGORY]->(Siemens), (Siemens)-[IN_COUNTRY]->(Munich, Germany), (Munich)-[IN_COUNTRY]->(Munich, Germany), (Siemens)-[HAS_PARENT]->(Munich, Germany), (Siemens)-[HAS_COMPETITOR]->(ABB), (Siemens)-[HAS_CEO]->(Roland Busch), (Siemens)-[IN_CITY]->(Munich), (Siemens)-[IN_COUNTRY]->(Germany), (Munich)-[IN_COUNTRY]->(Germany)
```

With the companies ontology all six entities get a type that is a label in the companies graph (`City`, `Country`, `IndustryCategory` instead of `Location` and `Concept`), and `(Siemens)-[HAS_COMPETITOR]->(ABB)` is written the way the graph writes it. So the agent can take a name and type from `memory-graph` and use them in a Cypher query unchanged.

What to know about it:

- **The switch has not been run on the workspace.** The view and the preview above are live. `--use` is covered by offline tests against a stubbed API only, and the workspace is still on `nams-default`.
- **Entity types are the reliable part; relationships are not yet.** Of the ten relationships above, four are right (`HAS_COMPETITOR`, `HAS_CEO` from Siemens, `IN_CITY`, and Munich `IN_COUNTRY` Germany). The others point the wrong way, use a type between the wrong kinds of entity, or point at a made-up `Munich, Germany`. The preview does not enforce the source and target types the ontology declares. With the default ontology the same text gave `(Siemens)-[FOUNDED_BY]->(Roland Busch)`, which the text does not say. A model does the extraction, so the output changes between runs.
- **Memory and the companies graph are two databases.** They are not joined by a stored link. The agent joins them by name and label.

## Trade-offs against typed tools

- The model writes the Cypher, so answers depend on it reading the schema. The demo graph repeats names (9 `Siemens` nodes); with a one-line hint in the agent instructions, the model ranked them by connections itself.
- A turn takes more steps (load skill, schema, then queries) and each command starts a process.
- Answers vary more from run to run than with fixed queries, which makes evals harder.

## Not done yet

- A click-through of memory in the Studio UI (the API it calls is checked, see [Memory in Studio](#memory-in-studio)).
- Running `npm run ontology -- --use companies` on the workspace, and a before-and-after comparison of what NAMS then stores.
- The NAMS processor, tools and `NamsMemory` as an npm package. They live in this project's `src/memory/`.
- Publishing `skills/` as an npm package so agents can use `skills: ['node_modules/@neo4j-labs/...']`.
