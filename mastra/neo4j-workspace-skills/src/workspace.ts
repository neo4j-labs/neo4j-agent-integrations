import { randomUUID } from 'node:crypto';
import { cpSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { LocalFilesystem, LocalSandbox, Workspace } from '@mastra/core/workspace';
import { DockerSandbox } from '@mastra/docker';
import { dockerImage, neo4jSandboxEnv, projectRoot, type SandboxKind } from './config';

export const workspaceDir = `${projectRoot}/workspace`;
const CONTAINER_DIR = '/workspace';

const listTree = (dir: string) => (readdirSync(dir, { recursive: true }) as string[]).sort();

function sameTree(source: string, copy: string) {
  try {
    const files = listTree(source);
    const copied = listTree(copy);
    return (
      files.length === copied.length &&
      files.every((path, i) => path === copied[i] && (statSync(`${source}/${path}`).isDirectory() || readFileSync(`${source}/${path}`).equals(readFileSync(`${copy}/${path}`))))
    );
  } catch {
    return false;
  }
}

export function installSkills(target = workspaceDir) {
  const source = `${projectRoot}/skills`;
  const installed = `${target}/skills`;
  if (sameTree(source, installed)) return;
  const staging = `${target}/.skills-${randomUUID()}`;
  cpSync(source, staging, { recursive: true });
  try {
    if (!sameTree(source, installed)) {
      rmSync(installed, { recursive: true, force: true });
      renameSync(staging, installed);
    }
  } catch (error) {
    if (!sameTree(source, installed)) throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function createSandbox(kind: SandboxKind) {
  const env = neo4jSandboxEnv();
  if (kind === 'local') return new LocalSandbox({ id: 'neo4j-skills-local', workingDirectory: workspaceDir, env });
  return new DockerSandbox({
    id: 'neo4j-skills-docker',
    image: dockerImage(),
    workingDirectory: CONTAINER_DIR,
    mounts: [{ type: 'bind', source: workspaceDir, target: CONTAINER_DIR, readOnly: true }],
    env,
    capDrop: ['ALL'],
    securityOpt: ['no-new-privileges:true'],
    memory: 512 * 1024 * 1024,
    pidsLimit: 128,
  });
}

export function createWorkspace(kind: SandboxKind) {
  installSkills();
  return new Workspace({
    id: `neo4j-skills-${kind}`,
    name: `Neo4j skills (${kind} sandbox)`,
    filesystem: new LocalFilesystem({
      basePath: workspaceDir,
      readOnly: true,
      ...(kind === 'docker' && {
        instructions: `Read-only files, the same ones the container sees at ${CONTAINER_DIR}. Use relative paths such as skills/neo4j-cypher/SKILL.md. Run commands without a cwd, or with cwd ${CONTAINER_DIR}.`,
      }),
    }),
    sandbox: createSandbox(kind),
    skills: ['skills'],
  });
}
