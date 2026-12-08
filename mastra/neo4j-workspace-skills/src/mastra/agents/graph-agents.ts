import { openai } from '@ai-sdk/openai';
import { Agent } from '@mastra/core/agent';
import { defaultUserId, modelId, type SandboxKind } from '../../config';
import { memoryEnabled, namsMemory } from '../../memory/nams';
import { createWorkspace } from '../../workspace';

export const graphInstructions = `You answer questions about companies, people and industries from a Neo4j knowledge graph.
Get every fact from the graph with the neo4j-cypher skill: load the skill, read the schema, then query.
This graph is Neo4j's public companies demo. Organization names repeat (there are several "Siemens" nodes), so pick the best-connected one unless the user says which.
Keep answers short and say when something isn't in the graph.
A system message may hold long-term memory about the user, recalled from Neo4j Agent Memory (NAMS): use it to personalise the answer, and don't query the graph for facts about the user.`;

const memoryNote = () =>
  memoryEnabled() ? `Long-term memory: Neo4j Agent Memory (NAMS), user "${defaultUserId()}" unless the request names one.` : 'Long-term memory: off (no NAMS_API_KEY).';

export function createGraphAgent(kind: SandboxKind) {
  return new Agent({
    id: `neo4j-graph-${kind}`,
    name: `Graph research (${kind} sandbox)`,
    description: `Answers from a Neo4j graph with the neo4j-cypher skill, run in the ${kind} sandbox. ${memoryNote()}`,
    instructions: graphInstructions,
    model: openai(modelId()),
    memory: namsMemory(),
    workspace: createWorkspace(kind),
  });
}

export const localGraphAgent = createGraphAgent('local');
export const dockerGraphAgent = createGraphAgent('docker');
