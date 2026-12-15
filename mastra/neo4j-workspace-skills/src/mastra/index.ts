import { Mastra } from '@mastra/core/mastra';
import { MASTRA_RESOURCE_ID_KEY } from '@mastra/core/request-context';
import { InMemoryStore } from '@mastra/core/storage';
import { MastraStorageExporter, Observability } from '@mastra/observability';
import { defaultUserId } from '../config';
import { dockerGraphAgent, localGraphAgent } from './agents/graph-agents';

process.env.MASTRA_AUTO_DETECT_URL ??= 'true';

export const mastra = new Mastra({
  agents: { localGraphAgent, dockerGraphAgent },
  server: {
    middleware: [
      async (c, next) => {
        c.get('requestContext').set(MASTRA_RESOURCE_ID_KEY, defaultUserId());
        await next();
      },
    ],
  },
  storage: new InMemoryStore(),
  observability: new Observability({
    configs: { default: { serviceName: 'neo4j-workspace-skills', exporters: [new MastraStorageExporter()] } },
  }),
});
