# Langflow + Neo4j MCP Server

Build a Langflow agent that answers questions about a Neo4j graph, using the official
**Neo4j MCP server**. Everything is done in the Langflow dashboard, with no code.

```
Chat Input ──► Agent ──► Chat Output
                 ▲ Tools
MCP Tools (Tool Mode) ── Neo4j MCP server ── Neo4j database
```

The agent never connects to the database itself. It calls two named tools from the MCP server:

- `get-schema` reads the graph's labels, relationships and properties.
- `read-cypher` runs a read-only Cypher query.

Tested with **Langflow 1.14** and **Neo4j MCP server 2.2**, against the public Neo4j demo database
(`companies`). You only need an **OpenAI API key**.

**Resources:** [Langflow docs](https://docs.langflow.org/) ·
[Langflow as an MCP client](https://docs.langflow.org/mcp-client) ·
[Neo4j MCP server](https://neo4j.com/docs/mcp/current/)

---

## Step 1: Install and start Langflow

You need Python 3.11 or newer. In a terminal:

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate

pip install langflow lfx-openai neo4j-mcp-server

export LANGFLOW_SUPERUSER=admin                     # Windows: set LANGFLOW_SUPERUSER=admin
export LANGFLOW_SUPERUSER_PASSWORD=choose-a-password  # Windows: set LANGFLOW_SUPERUSER_PASSWORD=...
langflow run
```

Open http://localhost:7860 and log in with that username and password.

- Langflow 1.14 refuses to start until `LANGFLOW_SUPERUSER_PASSWORD` is set.
- `neo4j-mcp-server` must be installed in the **same environment** as Langflow, because Langflow
  starts the MCP server for you.

## Step 2: Add your OpenAI API key

Open **Settings → Model Providers**, choose **OpenAI**, and paste your API key.

Alternatively, open **Settings → Global Variables** and add a variable named `OPENAI_API_KEY` of type
**Credential**. Either way, the key is stored once and never saved inside a flow.

## Step 3: Add the Neo4j MCP server

1. Open **Settings → MCP Servers** and click **Add MCP Server**.
2. Choose the **JSON** tab and paste:

   ```json
   {
     "mcpServers": {
       "neo4j": {
         "command": "python",
         "args": ["-m", "neo4j_mcp_server"],
         "env": {
           "NEO4J_MCP_URI": "neo4j+s://demo.neo4jlabs.com",
           "NEO4J_MCP_DATABASE": "companies",
           "NEO4J_MCP_USERNAME": "companies",
           "NEO4J_MCP_PASSWORD": "companies",
           "NEO4J_MCP_READ_ONLY": "true",
           "NEO4J_MCP_TOOLS": "get-schema,read-cypher",
           "NEO4J_MCP_LOG_LEVEL": "warning",
           "NEO4J_MCP_TELEMETRY": "false"
         }
       }
     }
   }
   ```

3. Save the server. The server **`neo4j`** appears in the list with **2 tools**.

The **STDIO** tab works too: enter the same Name, Command, Arguments and Environment Variables in
separate fields.

What these settings do:

| Setting | Effect |
| --- | --- |
| `NEO4J_MCP_URI`, `NEO4J_MCP_DATABASE` | Which Neo4j database to use. Replace with your own. |
| `NEO4J_MCP_USERNAME`, `NEO4J_MCP_PASSWORD` | Database login. Shown as `********` after saving. |
| `NEO4J_MCP_READ_ONLY` | `true` means the agent can never write to the database |
| `NEO4J_MCP_TOOLS` | Only these tools are offered to the agent |
| `NEO4J_MCP_LOG_LEVEL`, `NEO4J_MCP_TELEMETRY` | Quieter logs, no usage telemetry |

> Neo4j MCP server **2.x** uses the `NEO4J_MCP_` prefix for every setting. Older guides use names such
> as `NEO4J_URI`, which no longer work.

## Step 4: Build the flow

1. Click **New Flow → Blank Flow**.
2. From the left sidebar, drag these onto the canvas:
   - **Input & Output → Chat Input**
   - **Input & Output → Chat Output**
   - **Agent** (search for "Agent")
   - From the **MCP** section of the sidebar, the **neo4j** server. This adds an **MCP Tools**
     component that is already connected to it. Alternatively, search the sidebar for **MCP Tools**,
     drag it in, and choose `neo4j` in its **MCP Server** field.
3. Click the **MCP Tools** component and turn on **Tool Mode** in its toolbar. Its output becomes
   **Toolset**.
4. Draw three connections:
   - **Chat Input – Chat Message** → Agent **Input**
   - **MCP Tools – Toolset** → Agent **Tools**
   - **Agent – Response** → **Chat Output – Inputs**
5. Configure the **Agent**:
   - **Language Model**: OpenAI `gpt-5.4-mini`, or any OpenAI model in the list
   - **Agent Instructions**:
     ```
     You are a Neo4j graph database assistant.
     1. Call get-schema before writing Cypher. Never guess labels, relationship types or property names.
     2. Run read-only queries with read-cypher, always with a LIMIT clause.
     3. If a query errors, read the error, fix the Cypher, and try again.
     4. If the data is not in the graph, say so. Do not invent results.
     ```
   - Optional: under the Agent's advanced settings, switch off the built-in **Current Date** and
     **Calculator** tools so the agent only sees the Neo4j tools.

The finished flow looks like this. **MCP Tools** shows the `neo4j` server with its two actions,
`GET-SCHEMA` and `READ-CYPHER`:

![The Neo4j MCP Agent flow in Langflow: MCP Tools (Toolset) and Chat Input connected to the Agent, and the Agent's Response connected to Chat Output](images/neo4j_mcp_agent_flow.png)

## Step 5: Chat with it

Click **Playground** and ask:

- *How many organizations are in the graph, and what node labels exist?*
- *Which 3 cities have the most organizations?*
- *Which 5 organizations have the most employees?*

Above each answer, the Playground shows the steps the agent took: first `get-schema`, then
`read-cypher` with the Cypher it wrote. Click a step to see its input and output.

![Playground answer: the agent calls GET-SCHEMA and READ-CYPHER, then replies that there are 46,088 organizations and lists the node labels](images/neo4j_mcp_agent_playground.png)

Expected answers: **46,088** organizations, and for the cities question London (786),
New York City (721), Singapore (557).

Try *"Delete every Article node"*: the agent cannot do it, because the server only offers read-only
tools.

## Step 6: Save the flow in `flows/`

1. Click the flow name at the top of the editor → **Edit details**. Set a **Name** (for example
   `Neo4j MCP Agent`) and a **Description** (for example `Answers questions about a Neo4j graph through
   the Neo4j MCP server`). Otherwise Langflow keeps its automatic name and a random placeholder
   description.
2. Open the flow menu again → **Export**, and save the JSON file into this folder's
   [`flows/`](./flows/) directory, for example `flows/neo4j_mcp_agent.json`.

Anyone can then [import it](#import-a-saved-flow), from the dashboard or the command line.

What the exported file does **not** contain:

- **The OpenAI key.** It comes from step 2.
- **The MCP server's settings and credentials.** The file only refers to the server by its name,
  `neo4j`. Whoever imports the flow must add a server with exactly that name (step 3) first.

If you locked the flow before exporting, it opens read-only after import. Click the lock icon at the
top of the editor to unlock it.

---

## Ready-made flow

[`flows/neo4j_mcp_agent.json`](./flows/neo4j_mcp_agent.json) is the flow from steps 4–5, built and
exported in the dashboard. You can [import it](#import-a-saved-flow) instead of building it yourself. It
is also a fallback during a live demo.

## Import a saved flow

Whichever option you choose, the OpenAI key (step 2) and the `neo4j` MCP server (step 3) must be set up
once in your Langflow. Importing a flow does not add them.

| Option | Best for |
| --- | --- |
| **A. Dashboard** | One flow, no commands |
| **B. At startup** | Loading every flow in `flows/` in one go |
| **C. `lfx push`** | Adding or updating one flow while Langflow is running |

### Option A: Dashboard

On the projects page, click **Upload a flow** and choose the JSON file.

### Option B: Load the folder when Langflow starts

With the environment from step 1 active, go to this `langflow/` folder (the one that contains `flows/`)
and set one more variable before starting Langflow:

```bash
export LANGFLOW_SUPERUSER=admin
export LANGFLOW_SUPERUSER_PASSWORD=choose-a-password   # the same password as in step 1
export LANGFLOW_LOAD_FLOWS_PATH="$PWD/flows"           # full path to the flows folder
langflow run
```

Every `.json` file in `flows/` is then in your project when you log in. If you also
`export OPENAI_API_KEY=...` before the first start, Langflow saves it as a global variable and you can
skip step 2.

> **Edits can be lost.** While this variable is set, each restart overwrites a flow with the version in
> its file if both have the same flow ID, as `neo4j_mcp_agent.json` does. Export your changes first, or
> run `unset LANGFLOW_LOAD_FLOWS_PATH` after the first import.

### Option C: Push a flow to a running Langflow

`lfx` is installed together with Langflow. Create an API key under **Settings → Langflow API Keys**,
then run this in a second terminal, from this folder and with the same environment active:

```bash
export LANGFLOW_URL=http://localhost:7860
export LANGFLOW_API_KEY=your-langflow-api-key          # not the OpenAI key
lfx push flows/neo4j_mcp_agent.json
```

The command prints a link to the flow. Running it again updates the same flow instead of creating a
copy, so it also replaces any edits made in the dashboard. Add `--dry-run` to preview without changing
anything.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Langflow exits with "Set LANGFLOW_SUPERUSER_PASSWORD" | Set it before `langflow run` (step 1) |
| Login fails with "Incorrect username or password" after you changed `LANGFLOW_SUPERUSER_PASSWORD` | Langflow keeps the password from its first start and ignores a new one. Log in with the original password. |
| MCP server shows an error instead of "2 tools" | `neo4j-mcp-server` is not installed where Langflow runs. Run `pip install neo4j-mcp-server` in the same environment and restart Langflow. |
| An imported flow fails with "Timeout updating tool list" or "MCP server 'neo4j' is not configured" | Add the server from step 3, named exactly `neo4j` |
| Langflow stops at startup with "No such file or directory: 'flows'" (or another path) | `LANGFLOW_LOAD_FLOWS_PATH` points to a folder that does not exist. Go to the `langflow/` folder and run `export LANGFLOW_LOAD_FLOWS_PATH="$PWD/flows"` again, or run `unset LANGFLOW_LOAD_FLOWS_PATH` to start without loading flows. |
| The imported flow cannot be edited | It was exported while locked. Click the lock icon to unlock it. |
| The agent says it has no database tools | **Tool Mode** is off on MCP Tools, or Toolset is not connected to the Agent's **Tools** input |
| OpenAI 401 error | The API key from step 2 is missing or wrong |

**Why STDIO and not an HTTP MCP server?** Neo4j MCP 2.x can also run as a shared HTTP server, as in the
[Haystack](../haystack/neo4j_mcp_haystack.ipynb) and [Google ADK](../google-adk/google_adk.ipynb)
examples. However, Langflow 1.14 allows only 2 seconds for the MCP connection handshake, and against a
remote database such as the demo instance the Neo4j server takes longer than that. Letting Langflow
start the server itself (STDIO) avoids the problem.
