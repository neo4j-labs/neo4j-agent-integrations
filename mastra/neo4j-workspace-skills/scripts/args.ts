import { defaultUserId, SANDBOXES, type SandboxKind } from '../src/config';

const FLAGS = ['--sandbox', '--user', '--thread'];

export function parseArgs(argv = process.argv.slice(2)) {
  const values: Record<string, string | undefined> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (FLAGS.includes(argv[i])) values[argv[i]] = argv[++i];
    else rest.push(argv[i]);
  }
  const sandbox = values['--sandbox'] ?? 'local';
  const sandboxes = sandbox === 'all' ? [...SANDBOXES] : [sandbox as SandboxKind];
  if (!sandboxes.every((s) => SANDBOXES.includes(s))) throw new Error(`--sandbox must be one of ${SANDBOXES.join(', ')}, all`);
  return {
    sandboxes,
    userId: values['--user'] ?? defaultUserId(),
    threadId: values['--thread'],
    flags: rest.filter((a) => a.startsWith('--')),
    question: rest.filter((a) => !a.startsWith('--')).join(' ').trim(),
  };
}
