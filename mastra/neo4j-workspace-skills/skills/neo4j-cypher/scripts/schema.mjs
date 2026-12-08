#!/usr/bin/env node
// Prints node labels with their properties, and relationship patterns. Labels starting with _ are tool metadata and skipped.
import { print, runRead } from './neo4j.mjs';

const [schema] = await runRead(`
  CALL db.schema.visualization() YIELD relationships
  WITH [r IN relationships | {from: startNode(r).name, type: type(r), to: endNode(r).name}] AS rels
  CALL db.schema.nodeTypeProperties() YIELD nodeLabels, propertyName, propertyTypes
  WITH rels, nodeLabels[0] AS label, collect(propertyName + ': ' + coalesce(propertyTypes[0], '?')) AS properties
  WHERE label IS NOT NULL AND NOT label STARTS WITH '_'
  RETURN collect({label: label, properties: properties}) AS nodes,
         [r IN rels WHERE NOT r.from STARTS WITH '_' AND NOT r.to STARTS WITH '_' | '(:' + r.from + ')-[:' + r.type + ']->(:' + r.to + ')'] AS relationships`);

print(schema ?? { nodes: [], relationships: [] });
