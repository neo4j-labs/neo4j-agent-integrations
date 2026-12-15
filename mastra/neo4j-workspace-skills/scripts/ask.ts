import { RequestContext } from '@mastra/core/request-context';
import { createGraphAgent } from '../src/mastra/agents/graph-agents';
import { memoryEnabled } from '../src/memory/nams';
import { scopeContext } from '../src/memory/scope';
import { parseArgs } from './args';
import { turnStats } from './stats';

const { sandboxes, question, userId, threadId } = parseArgs();
const ask = question || 'Which industry is New Energy Group in, which cities is it in, and which company has it as a subsidiary?';

for (const kind of sandboxes) {
  console.log(`\n== ${kind} sandbox · memory ${memoryEnabled() ? `on (user ${userId})` : 'off'}: ${ask}`);
  const agent = createGraphAgent(kind);
  const workspace = await agent.getWorkspace();
  try {
    const startedAt = Date.now();
    const result = await agent.generate(ask, {
      maxSteps: 15,
      requestContext: scopeContext(new RequestContext(), { userId, threadId }),
      onStepFinish: ({ toolCalls }) => {
        for (const call of toolCalls ?? []) {
          const { toolName, args } = call.payload;
          console.log(`  → ${toolName} ${JSON.stringify(args).slice(0, 240)}`);
        }
      },
    });
    console.log(`\n${result.text}\n\n[${turnStats(result, startedAt)}]`);
  } finally {
    await workspace?.destroy();
  }
}
