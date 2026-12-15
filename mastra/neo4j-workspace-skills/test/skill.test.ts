import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { neo4jSandboxEnv, projectRoot } from '../src/config';
import { createWorkspace, installSkills } from '../src/workspace';

const execFileAsync = promisify(execFile);

const skillDir = `${projectRoot}/skills/neo4j-cypher`;
const script = (name: string) => `${skillDir}/scripts/${name}`;
const runNode = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  spawnSync('node', args, { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

describe('neo4j-cypher skill', () => {
  it('has spec-valid frontmatter whose name matches the folder', () => {
    const [, frontmatter] = readFileSync(`${skillDir}/SKILL.md`, 'utf8').split('---');
    const name = frontmatter.match(/^name: (.+)$/m)?.[1];
    const description = frontmatter.match(/^description: (.+)$/m)?.[1] ?? '';
    expect(name).toBe('neo4j-cypher');
    expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
  });

  it('is discovered by a Mastra workspace, with its scripts and references', async () => {
    const workspace = createWorkspace('local');
    const skill = await workspace.skills!.get('neo4j-cypher');
    expect(skill?.path).toBe('skills/neo4j-cypher');
    expect(await workspace.skills!.listScripts('neo4j-cypher')).toEqual(
      expect.arrayContaining([expect.stringContaining('query.mjs'), expect.stringContaining('schema.mjs')]),
    );
    expect(await workspace.skills!.listReferences('neo4j-cypher')).toEqual([expect.stringContaining('cypher-patterns.md')]);
  });

  it('scripts only use Node built-ins, so any sandbox image with Node works', () => {
    for (const name of ['neo4j.mjs', 'query.mjs', 'schema.mjs']) {
      const imports = [...readFileSync(script(name), 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      expect(imports.every((spec) => spec.startsWith('./') || spec.startsWith('node:'))).toBe(true);
    }
  });

  it('query.mjs prints usage without a statement', () => {
    const result = runNode([script('query.mjs')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage:');
  });

  it('query.mjs rejects bad params and limits before connecting', () => {
    expect(runNode([script('query.mjs'), 'RETURN 1', '{bad']).stderr).toContain('not valid JSON');
    expect(runNode([script('query.mjs'), 'RETURN 1', '[1]']).stderr).toContain('JSON object');
    expect(runNode([script('query.mjs'), 'RETURN 1', '--limit', '500']).stderr).toContain('--limit');
  });

  it('exits 2 with the missing settings when Neo4j is not configured', () => {
    const result = runNode([script('query.mjs'), 'RETURN 1']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('NEO4J_HTTP_URL, NEO4J_USERNAME, NEO4J_PASSWORD');
  });
});

describe('sandbox environment', () => {
  it('passes only the Neo4j settings', () => {
    expect(Object.keys(neo4jSandboxEnv()).sort()).toEqual(['NEO4J_DATABASE', 'NEO4J_HTTP_URL', 'NEO4J_PASSWORD', 'NEO4J_USERNAME']);
  });

  it('keeps host secrets out of local sandbox commands', async () => {
    process.env.OPENAI_API_KEY ??= 'sk-test';
    const workspace = createWorkspace('local');
    const result = await workspace.sandbox!.executeCommand!('node', ['-e', 'console.log(process.env.OPENAI_API_KEY ?? "absent")']);
    expect(result.stdout.trim()).toBe('absent');
    await workspace.destroy();
  });

  it('gives the agent no file-writing tools', () => {
    expect(createWorkspace('local').filesystem?.readOnly).toBe(true);
  });
});

describe('skill install', () => {
  const installed = (target: string) => `${target}/skills/neo4j-cypher/SKILL.md`;

  it('copies the skills, leaves a current copy alone and replaces a stale one', () => {
    const target = mkdtempSync(`${tmpdir()}/skills-install-`);
    installSkills(target);
    expect(readFileSync(installed(target), 'utf8')).toBe(readFileSync(`${skillDir}/SKILL.md`, 'utf8'));

    utimesSync(installed(target), 0, 0);
    installSkills(target);
    expect(statSync(installed(target)).mtimeMs).toBe(0);

    writeFileSync(`${target}/skills/stale.txt`, 'old');
    installSkills(target);
    expect(existsSync(`${target}/skills/stale.txt`)).toBe(false);
    expect(readdirSync(target)).toEqual(['skills']);
    rmSync(target, { recursive: true, force: true });
  });

  it('survives several processes installing at once', async () => {
    const target = mkdtempSync(`${tmpdir()}/skills-install-`);
    const code = `import { installSkills } from '${projectRoot}/src/workspace.ts'; installSkills(process.argv[1]);`;
    const runs = await Promise.allSettled(
      Array.from({ length: 4 }, () => execFileAsync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code, target], { cwd: projectRoot })),
    );
    expect(runs.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(readFileSync(installed(target), 'utf8')).toBe(readFileSync(`${skillDir}/SKILL.md`, 'utf8'));
    expect(readdirSync(target)).toEqual(['skills']);
    rmSync(target, { recursive: true, force: true });
  }, 30_000);
});
