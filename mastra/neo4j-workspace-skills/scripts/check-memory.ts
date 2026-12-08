import { spawnSync } from 'node:child_process';
import { projectRoot } from '../src/config';
import { checkNams } from '../src/memory/health';
import { getNamsClient } from '../src/memory/nams';
import { parseArgs } from './args';

const { sandboxes, flags } = parseArgs();
const FACT = 'Nordwind Turbines';

const health = await checkNams();
if (!health.ok) {
  console.log(`FAIL NAMS ${health.reason}: ${health.detail}`);
  process.exit(1);
}
console.log(`ok   NAMS: ${health.detail}`);

const userId = `check-memory-${Date.now()}`;
const client = getNamsClient();

const session = async (text: string) => {
  const { id } = await client.shortTerm.createConversation({ userId });
  const run = spawnSync('npx', ['tsx', 'scripts/ask.ts', '--sandbox', sandboxes[0], '--user', userId, '--thread', id, text], { cwd: projectRoot, encoding: 'utf8' });
  const lines = `${run.stdout}${run.stderr}`.trim().split('\n').filter((line) => line.trim());
  return { answer: lines.filter((line) => !line.startsWith('[')).pop() ?? '', stats: lines.filter((line) => line.startsWith('[')).pop() ?? '' };
};

let passed = false;
try {
  const first = await session(`Please remember this about me: I work at ${FACT} in Aarhus as a supply chain analyst.`);
  console.log(`session 1 › ${first.answer} ${first.stats}`);

  await new Promise((r) => setTimeout(r, 20_000));

  const second = await session('Which company do I work at? Answer with the company name only.');
  console.log(`session 2 › ${second.answer} ${second.stats}`);
  passed = second.answer.includes('Nordwind');

  const conversations = await client.shortTerm.listConversations({ userId, limit: 10 });
  console.log(`${conversations.length >= 2 ? 'ok  ' : 'FAIL'} NAMS holds ${conversations.length} conversation(s) for ${userId}`);
  passed &&= conversations.length >= 2;
  if (!flags.includes('--keep')) for (const c of conversations) await client.shortTerm.deleteConversation(c.id).catch(() => {});
} catch (error) {
  console.log(`FAIL ${(error as Error).message}`);
}
console.log(passed ? 'ok   session 2 recalled the fact from session 1' : 'FAIL session 2 did not recall the fact');
process.exit(passed ? 0 : 1);
