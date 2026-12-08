# Cypher patterns

Read-only patterns for common questions. Replace labels, types and properties with ones from `schema.mjs`.

## Find a node when names repeat

Several nodes can share a name. Take the best-connected one, or list them with something that tells them apart.

```cypher
MATCH (o:Organization {name: $name})
WITH o ORDER BY COUNT { (o)--() } DESC LIMIT 1
RETURN o.name AS name, o.summary AS summary
```

## Partial or case-insensitive names

```cypher
MATCH (o:Organization)
WHERE toLower(o.name) CONTAINS toLower($text)
RETURN o.name AS name LIMIT 10
```

## Collect neighbours in one row

```cypher
MATCH (o:Organization {name: $name})
RETURN o.name AS name,
       [(o)-[:HAS_CEO]->(p:Person) | p.name] AS ceo,
       [(o)-[:HAS_SUBSIDIARY]->(s:Organization) | s.name][..10] AS subsidiaries
```

## Count and rank

```cypher
MATCH (o:Organization)-[:HAS_CATEGORY]->(c:IndustryCategory)
RETURN c.name AS industry, count(o) AS organizations
ORDER BY organizations DESC LIMIT 10
```

## Shortest connection between two nodes

Bound the path length: unbounded patterns can scan the whole graph.

```cypher
MATCH (a:Organization {name: $from}), (b:Organization {name: $to})
MATCH p = shortestPath((a)-[*..4]-(b))
RETURN [n IN nodes(p) | coalesce(n.name, n.title)] AS path, [r IN relationships(p) | type(r)] AS hops
LIMIT 1
```

## Relationships in either direction

Leave out the arrow when direction doesn't matter, such as competitors: `(a)-[:HAS_COMPETITOR]-(b)`.

## Optional parts

Use `OPTIONAL MATCH` or a pattern comprehension (`[(o)-->(x) | x.name]`) so a missing neighbour doesn't drop the whole row.
