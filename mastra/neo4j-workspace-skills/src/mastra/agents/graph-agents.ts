import { openai } from '@ai-sdk/openai';
import { Agent } from '@mastra/core/agent';
import { defaultUserId, modelId, namsMode, type SandboxKind } from '../../config';
import { mastraMemory } from '../../memory/mastra';
import { memoryEnabled, namsMemory, namsProcessor, namsTools } from '../../memory/nams';
import { createWorkspace } from '../../workspace';

export const graphInstructions = `You answer questions about companies, people and industries from a Neo4j knowledge graph.
Get every fact from the graph with the neo4j-cypher skill: load the skill, read the schema, then query.
This graph is Neo4j's public companies demo. Organization names repeat (there are several "Siemens" nodes), so pick the best-connected one unless the user says which.
Keep answers short and say when something isn't in the graph.
A system message may hold long-term memory about the user, recalled from Neo4j Agent Memory (NAMS): use it to personalise the answer, and don't query the graph for facts about the user.`;

export const memoryToolInstructions = `You also have three memory tools. memory-search looks through this user's earlier sessions when the recalled memory doesn't cover the question. memory-remember saves one durable fact about the user when they ask you to remember something or state a lasting preference, role or interest. memory-graph lists the people, companies, places and topics from this user's conversations and how they connect: use it for questions about what the user has discussed, then look the names up in the companies graph with the skill.`;

const memoryNote = () => {
  if (!memoryEnabled()) return namsMode() === 'processors' ? 'Memory: Mastra Memory only (no NAMS_API_KEY).' : 'Long-term memory: off (no NAMS_API_KEY).';
  const where = namsMode() === 'processors' ? 'Mastra Memory for the thread, Neo4j Agent Memory (NAMS) beside it' : 'Neo4j Agent Memory (NAMS)';
  return `Long-term memory: ${where}, user "${defaultUserId()}" unless the request names one.`;
};

export function createGraphAgent(kind: SandboxKind) {
  const beside = namsMode() === 'processors';
  const processor = beside ? namsProcessor() : undefined;
  const tools = namsTools();
  return new Agent({
    id: `neo4j-graph-${kind}`,
    name: `Graph research (${kind} sandbox)`,
    description: `Answers from a Neo4j graph with the neo4j-cypher skill, run in the ${kind} sandbox. ${memoryNote()}`,
    instructions: tools ? `${graphInstructions}\n${memoryToolInstructions}` : graphInstructions,
    model: openai(modelId()),
    memory: beside ? mastraMemory() : namsMemory(),
    ...(processor ? { inputProcessors: [processor], outputProcessors: [processor] } : {}),
    ...(tools ? { tools } : {}),
    workspace: createWorkspace(kind),
  });
}

export const localGraphAgent = createGraphAgent('local');
export const dockerGraphAgent = createGraphAgent('docker');
