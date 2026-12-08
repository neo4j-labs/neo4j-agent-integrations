# Neo4j skills and NAMS memory for Mastra Workspaces

A Neo4j skill that any Mastra agent can use through a [Workspace](https://mastra.ai/docs/sandbox/overview), with no Neo4j code in the agent. The agent reads `SKILL.md`, then runs the skill's scripts in a sandbox: on the host (`LocalSandbox`) or in a Docker container (`@mastra/docker`).

The same agent gets its memory from [NAMS](https://memory.neo4jlabs.com) (Neo4j Agent Memory) through Mastra's own `memory` setting: a thread is a NAMS conversation, and each turn recalls what NAMS knows about the user and saves the turn. See [Memory](#memory-nams).

```
skills/neo4j-cypher/
  SKILL.md                      when to use it, steps, errors
  scripts/schema.mjs            node labels + properties, relationship patterns
  scripts/query.mjs             one read-only Cypher statement with parameters
  scripts/neo4j.mjs             shared: Query API call, result shaping, output cap
  references/cypher-patterns.md duplicate names, counting, paths, optional parts
src/workspace.ts                Workspace = read-only filesystem + sandbox + skills
src/memory/nams-memory.ts       NamsMemory: a Mastra memory class kept in NAMS
src/memory/reasoning.ts         each turn saved as a NAMS reasoning trace
src/memory/nams.ts              namsMemory(): the agent's memory, off without a key
src/memory/scope.ts             scripts: user and thread into Mastra's request context
src/memory/health.ts            check:nams: key, workspace database, extraction worker
src/mastra/agents/graph-agents.ts  one agent per sandbox, same instructions
src/mastra/index.ts             both agents, the Studio user, in-memory traces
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
- **Clean skills each start.** `installSkills()` copies `skills/` into `workspace/skills/` on start; the agent's filesystem is read-only and the Docker mount is read-only.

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
npm run chat -- --sandbox docker --user alice   # a thread NAMS remembers; --thread <id> continues one
npm run check:memory                # session 1 states a fact; a new process and thread recalls it
npm run reasoning -- --user alice   # the reasoning steps and tool calls NAMS holds for a thread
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

To test all of this step by step, in Studio and from the command line, follow [TESTING.md](./TESTING.md).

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

These were API calls, not clicks in the Studio UI. Conversations saved before this change have no title, so Studio lists them without one.

## Trade-offs against typed tools

- The model writes the Cypher, so answers depend on it reading the schema. The demo graph repeats names (9 `Siemens` nodes); with a one-line hint in the agent instructions, the model ranked them by connections itself.
- A turn takes more steps (load skill, schema, then queries) and each command starts a process.
- Answers vary more from run to run than with fixed queries, which makes evals harder.

## Not done yet

- A click-through of memory in the Studio UI (the API it calls is checked, see [Memory in Studio](#memory-in-studio)).
- Memory tools (`search-memory`, `remember`) for the model to call itself.
- Publishing `skills/` as an npm package so agents can use `skills: ['node_modules/@neo4j-labs/...']`.
