interface Turn {
  steps?: { toolCalls?: unknown[] }[];
  totalUsage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
}

export function turnStats({ steps = [], totalUsage = {} }: Turn, startedAt: number) {
  const tools = steps.reduce((n, step) => n + (step.toolCalls?.length ?? 0), 0);
  const { inputTokens = 0, outputTokens = 0, totalTokens = inputTokens + outputTokens } = totalUsage;
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  return `${steps.length} steps · ${tools} tool calls · ${totalTokens} tokens (${inputTokens} in, ${outputTokens} out) · ${seconds}s`;
}
