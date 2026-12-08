import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { LocalFilesystem, LocalSandbox, Workspace } from '@mastra/core/workspace';
import { DockerSandbox } from '@mastra/docker';
import { dockerImage, neo4jSandboxEnv, projectRoot, type SandboxKind } from './config';

export const workspaceDir = join(projectRoot, 'workspace');
const CONTAINER_DIR = '/workspace';

export function installSkills(target = workspaceDir) {
  rmSync(join(target, 'skills'), { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(join(projectRoot, 'skills'), join(target, 'skills'), { recursive: true });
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
