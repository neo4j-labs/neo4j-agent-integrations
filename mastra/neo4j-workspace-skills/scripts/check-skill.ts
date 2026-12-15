import { createWorkspace } from '../src/workspace';
import { parseArgs } from './args';

const SCRIPTS = 'skills/neo4j-cypher/scripts';
let failed = false;

function report(ok: boolean, label: string, detail = '') {
  if (!ok) failed = true;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
}

for (const kind of parseArgs().sandboxes) {
  console.log(`\n== ${kind} sandbox`);
  const workspace = createWorkspace(kind);
  try {
    await workspace.init();
    const skill = await workspace.skills?.get('neo4j-cypher');
    report(!!skill, 'skill discovered', skill?.path);

    const run = (...args: string[]) => workspace.sandbox!.executeCommand!('node', args, { timeout: 60_000 });

    const schema = await run(`${SCRIPTS}/schema.mjs`);
    report(schema.exitCode === 0 && schema.stdout.includes('"Organization"'), 'schema.mjs', schema.stderr.trim() || `${schema.stdout.length} chars`);

    const query = await run(
      `${SCRIPTS}/query.mjs`,
      'MATCH (o:Organization {name: $name}) WITH o ORDER BY COUNT { (o)--() } DESC LIMIT 1 MATCH (o)-[:HAS_CATEGORY]->(i:IndustryCategory) RETURN i.name AS category LIMIT 3',
      JSON.stringify({ name: 'New Energy Group' }),
    );
    report(query.exitCode === 0 && query.stdout.includes('"category"'), 'query.mjs', query.stdout.trim() || query.stderr.trim());

    const write = await run(`${SCRIPTS}/query.mjs`, 'CREATE (n:ShouldNotExist) RETURN n');
    report(write.exitCode !== 0 && write.stderr.includes('AccessMode'), 'write rejected', write.stderr.trim());

    const secret = await run('-e', 'console.log(process.env.OPENAI_API_KEY ?? process.env.NAMS_API_KEY ?? "absent")');
    report(secret.stdout.trim() === 'absent', 'OpenAI and NAMS keys not in sandbox');
  } catch (error) {
    report(false, 'sandbox', (error as Error).message);
  } finally {
    await workspace.destroy();
  }
}

process.exit(failed ? 1 : 0);
