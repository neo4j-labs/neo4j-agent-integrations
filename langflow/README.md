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

Anyone can then load it with **Upload a flow** on the projects page, after doing steps 1–3.

What the exported file does **not** contain:

- **The OpenAI key.** It comes from step 2.
- **The MCP server's settings and credentials.** The file only refers to the server by its name,
  `neo4j`. Whoever imports the flow must add a server with exactly that name (step 3) first.

If you locked the flow before exporting, it opens read-only after import. Click the lock icon at the
top of the editor to unlock it.

---

## Ready-made flows

[`flows/`](./flows/) already contains working flows you can upload instead of building them yourself.
They are also a fallback during a live demo.

| File | What it does |
| --- | --- |
| [`neo4j_mcp_agent.json`](./flows/neo4j_mcp_agent.json) | The flow from steps 4–5, built and exported in the dashboard |
| [`neo4j_mcp_agent_investments.json`](./flows/neo4j_mcp_agent_investments.json) | The same agent plus a custom "Neo4j Investments" component as a second tool |
| [`neo4j_text_to_cypher.json`](./flows/neo4j_text_to_cypher.json) | No agent: the model only writes Cypher, and a "Cypher Guard" component checks it with `EXPLAIN` and runs it only if it is read-only |

All three need steps 1–3 first. Replace them with your own exports from step 6 whenever you like.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Langflow exits with "Set LANGFLOW_SUPERUSER_PASSWORD" | Set it before `langflow run` (step 1) |
| MCP server shows an error instead of "2 tools" | `neo4j-mcp-server` is not installed where Langflow runs. Run `pip install neo4j-mcp-server` in the same environment and restart Langflow. |
| After uploading a flow: "MCP server 'neo4j' is not configured" | Add the server from step 3, named exactly `neo4j` |
| The uploaded flow cannot be edited | It was exported while locked. Click the lock icon to unlock it. |
| The agent says it has no database tools | **Tool Mode** is off on MCP Tools, or Toolset is not connected to the Agent's **Tools** input |
| OpenAI 401 error | The API key from step 2 is missing or wrong |

**Why STDIO and not an HTTP MCP server?** Neo4j MCP 2.x can also run as a shared HTTP server, as in the
[Haystack](../haystack/neo4j_mcp_haystack.ipynb) and [Google ADK](../google-adk/google_adk.ipynb)
examples. However, Langflow 1.14 allows only 2 seconds for the MCP connection handshake, and against a
remote database such as the demo instance the Neo4j server takes longer than that. Letting Langflow
start the server itself (STDIO) avoids the problem.
