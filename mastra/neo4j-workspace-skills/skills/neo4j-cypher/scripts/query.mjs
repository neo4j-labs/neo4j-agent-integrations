#!/usr/bin/env node
// Runs one read-only Cypher statement: query.mjs '<cypher>' ['<params as JSON>'] [--limit N]
import { fail, print, runRead } from './neo4j.mjs';

const USAGE = `Usage: node query.mjs '<cypher>' ['<params as JSON>'] [--limit N]
Example: node query.mjs 'MATCH (o:Organization {name: $name}) RETURN o.name LIMIT 5' '{"name":"Siemens"}'`;

const args = process.argv.slice(2);
const limitAt = args.indexOf('--limit');
const limit = limitAt >= 0 ? Number(args.splice(limitAt, 2)[1]) : 25;
const [statement, paramsJson] = args;

if (!statement?.trim()) fail(USAGE);
if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail('--limit must be a whole number from 1 to 200');

let parameters = {};
if (paramsJson) {
  try {
    parameters = JSON.parse(paramsJson);
  } catch {
    fail(`Params are not valid JSON: ${paramsJson}\n${USAGE}`);
  }
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) fail('Params must be a JSON object');
}

const rows = await runRead(statement, parameters);
print({ rowCount: rows.length, ...(rows.length > limit ? { shown: limit } : {}), rows: rows.slice(0, limit) });
