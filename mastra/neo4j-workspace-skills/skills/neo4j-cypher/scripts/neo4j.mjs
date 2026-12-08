// Shared by schema.mjs and query.mjs: read-only Cypher over the Neo4j Query API, no npm packages.

const MAX_OUTPUT_CHARS = 20_000;
const TIMEOUT_MS = Number(process.env.NEO4J_TIMEOUT_MS) || 30_000;

export function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function connection() {
  const url = process.env.NEO4J_HTTP_URL?.replace(/\/+$/, '');
  const username = process.env.NEO4J_USERNAME;
  const password = process.env.NEO4J_PASSWORD;
  const missing = [!url && 'NEO4J_HTTP_URL', !username && 'NEO4J_USERNAME', !password && 'NEO4J_PASSWORD'].filter(Boolean);
  if (missing.length) fail(`Not configured: ${missing.join(', ')} must be set in the sandbox environment.`, 2);
  const database = process.env.NEO4J_DATABASE || 'neo4j';
  return {
    endpoint: `${url}/db/${encodeURIComponent(database)}/query/v2`,
    auth: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  };
}

// Read mode is enforced by the server: any write fails with Neo.ClientError.Statement.AccessMode.
export async function runRead(statement, parameters = {}) {
  const { endpoint, auth } = connection();
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: auth },
      body: JSON.stringify({ statement, parameters, accessMode: 'Read' }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    fail(`Neo4j unreachable at ${endpoint}: ${error.name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS} ms` : error.message}`);
  }
  const body = await response.json().catch(() => ({}));
  if (body.errors?.length) fail(body.errors.map((e) => `${e.code}: ${e.message}`).join('\n'));
  if (!response.ok) fail(`Neo4j returned HTTP ${response.status}`);
  const { fields = [], values = [] } = body.data ?? {};
  return values.map((row) => Object.fromEntries(fields.map((field, i) => [field, compact(row[i])])));
}

// Nodes and relationships become plain maps; long number arrays (embeddings) are elided.
function compact(value) {
  if (Array.isArray(value)) {
    if (value.length > 32 && value.every((v) => typeof v === 'number')) return `[${value.length} numbers]`;
    return value.map(compact);
  }
  if (value && typeof value === 'object') {
    if ('elementId' in value && 'properties' in value) {
      const kind = value.labels ? { labels: value.labels } : { type: value.type };
      return { ...kind, ...compact(value.properties) };
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, compact(v)]));
  }
  return value;
}

export function print(result) {
  const text = JSON.stringify(result);
  process.stdout.write(
    text.length > MAX_OUTPUT_CHARS
      ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n... output cut at ${MAX_OUTPUT_CHARS} characters: return fewer rows or columns.\n`
      : `${text}\n`,
  );
}
