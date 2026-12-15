import { checkNams } from '../src/memory/health';

const EXIT = { off: 4, database: 3, stalled: 2, auth: 1, unreachable: 1 } as const;

const health = await checkNams();
console.log(health.ok ? `NAMS ok: ${health.detail}` : `NAMS ${health.reason}: ${health.detail}`);
process.exit(health.ok ? 0 : EXIT[health.reason]);
