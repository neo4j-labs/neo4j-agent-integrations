import { createInterface } from 'node:readline/promises';
import { RequestContext } from '@mastra/core/request-context';
import { createGraphAgent } from '../src/mastra/agents/graph-agents';
import { memoryEnabled } from '../src/memory/nams';
import { scopeContext } from '../src/memory/scope';
import { parseArgs } from './args';
import { turnStats } from './stats';

const { sandboxes, userId, threadId } = parseArgs();
const agent = createGraphAgent(sandboxes[0]);
const workspace = await agent.getWorkspace();

const thread = threadId ?? crypto.randomUUID();
console.log(`${sandboxes[0]} sandbox · user ${userId} · memory ${memoryEnabled() ? `on (thread ${thread})` : 'off'}\nType a message, or "exit".\n`);

const messages: ({ role: 'user'; content: string } | { role: 'assistant'; content: string })[] = [];
const rl = createInterface({ input: process.stdin, output: process.stdout });
const prompt = () => process.stdout.write('you › ');
try {
  prompt();
  for await (const line of rl) {
    const text = line.trim();
    if (!text || text === 'exit') break;
    if (!process.stdin.isTTY) console.log(text);
    messages.push({ role: 'user', content: text });
    const startedAt = Date.now();
    const result = await agent.generate(memoryEnabled() ? text : messages, {
      maxSteps: 15,
      requestContext: scopeContext(new RequestContext(), { userId, threadId: thread }),
      onStepFinish: ({ toolCalls }) => {
        for (const call of toolCalls ?? []) console.log(`  → ${call.payload.toolName} ${JSON.stringify(call.payload.args).slice(0, 160)}`);
      },
    });
    messages.push({ role: 'assistant', content: result.text });
    console.log(`\nagent › ${result.text}\n[${turnStats(result, startedAt)}]\n`);
    prompt();
  }
} finally {
  rl.close();
  await workspace?.destroy();
}
