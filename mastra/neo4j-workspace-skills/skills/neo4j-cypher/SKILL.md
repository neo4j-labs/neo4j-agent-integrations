---
name: neo4j-cypher
description: Answer questions from a Neo4j graph database. Reads the graph schema and runs read-only Cypher queries. Use when a question needs facts, counts, paths or relationships stored in Neo4j.
compatibility: Node.js 18 or later, no npm packages. The sandbox needs NEO4J_HTTP_URL, NEO4J_USERNAME and NEO4J_PASSWORD; NEO4J_DATABASE defaults to neo4j.
metadata:
  publisher: Neo4j Labs
---

# Neo4j Cypher

Two scripts in this skill's `scripts/` folder talk to Neo4j over HTTPS. Run them with `execute_command`, using the skill path the `skill` tool showed you, for example `node skills/neo4j-cypher/scripts/schema.mjs`.

Every query runs in read mode: the database rejects writes, so don't try to create, update or delete data.

## Steps

1. **Read the schema once per conversation.**
   `node <skill path>/scripts/schema.mjs`
   It prints every node label with its properties and every relationship as `(:From)-[:TYPE]->(:To)`. Use only labels, types and properties that appear there.

2. **Query.**
   `node <skill path>/scripts/query.mjs '<cypher>' '<params as JSON>'`
   - Put values in parameters (`$name`), never pasted into the Cypher text. This avoids quoting problems in the shell.
   - Wrap the Cypher in single quotes and use only double quotes inside it.
   - Add `LIMIT` to every query that can return many rows. The script shows 25 rows by default; pass `--limit N` (at most 200) for more.
   - Return the properties you need (`o.name AS name`), not whole nodes.

3. **Read the result.** The script prints JSON: `rowCount`, the `rows`, and `shown` when it cut rows. When it exits with an error, read the message, fix the query and try again. Stop after three failed attempts and say what went wrong.

4. **Answer from the rows only.** If the graph has no answer, say so; don't fill gaps from general knowledge without saying which parts did not come from the graph.

## Example

```bash
node skills/neo4j-cypher/scripts/query.mjs \
  'MATCH (o:Organization {name: $name})-[:HAS_COMPETITOR]-(c:Organization) RETURN c.name AS competitor LIMIT 10' \
  '{"name":"Siemens"}'
```

```json
{"rowCount":10,"rows":[{"competitor":"Markforged"},{"competitor":"Invensys"}]}
```

See [references/cypher-patterns.md](references/cypher-patterns.md) for counting, paths, text search and duplicate names.

## Errors

| Message | Meaning |
|---|---|
| `Not configured: ...` (exit 2) | The sandbox lacks the Neo4j settings. Tell the user; retrying won't help. |
| `Neo.ClientError.Statement.SyntaxError` | Fix the Cypher. |
| `Neo.ClientError.Statement.AccessMode` | The query tried to write. Only read queries are allowed. |
| `Neo4j unreachable ...` | Network or server problem. Retry once, then tell the user. |
