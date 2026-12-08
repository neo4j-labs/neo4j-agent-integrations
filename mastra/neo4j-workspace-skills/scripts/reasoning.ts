import { describeError, getNamsClient } from '../src/memory/nams';
import { THREAD_KEY } from '../src/memory/conversations';
import { parseArgs } from './args';

const { userId, threadId } = parseArgs();
const client = getNamsClient();

const conversations = await client.shortTerm.listConversations({ userId, limit: 100 });
const latestFirst = [...conversations].sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt));
const conversation = threadId ? latestFirst.find((c) => c.id === threadId || c.metadata?.[THREAD_KEY] === threadId) : latestFirst[0];
if (!conversation) {
  console.log(`No NAMS conversation for user ${userId}${threadId ? ` and thread ${threadId}` : ''}.`);
  process.exit(1);
}

const short = (value: unknown, max = 200) => {
  const text = (typeof value === 'string' ? value : JSON.stringify(value) ?? '').replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

console.log(`user ${userId} · thread ${conversation.metadata?.[THREAD_KEY] ?? conversation.id} · conversation ${conversation.id}\n"${conversation.title ?? ''}"\n`);
try {
  const steps = (await client.reasoning.getTraceByConversation(conversation.id)).steps.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let calls = 0;
  for (const [i, step] of steps.entries()) {
    const { toolCalls } = await client.reasoning.explainStep(step.id);
    calls += toolCalls.length;
    console.log(`${i + 1}. [${step.actionTaken}] ${short(step.reasoning)}`);
    for (const call of toolCalls) console.log(`     → ${call.toolName} ${short(call.arguments, 160)} (${call.status})`);
    if (step.result) console.log(`     = ${short(step.result)}`);
  }
  console.log(`\n${steps.length} step(s), ${calls} tool call(s)`);
  process.exit(steps.length ? 0 : 1);
} catch (error) {
  console.log(`FAIL ${describeError(error)}`);
  process.exit(1);
}
