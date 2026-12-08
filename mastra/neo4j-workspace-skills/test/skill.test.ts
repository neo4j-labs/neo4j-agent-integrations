import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { neo4jSandboxEnv, projectRoot } from '../src/config';
import { createWorkspace } from '../src/workspace';

const skillDir = join(projectRoot, 'skills', 'neo4j-cypher');
const script = (name: string) => join(skillDir, 'scripts', name);
const runNode = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  spawnSync('node', args, { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

describe('neo4j-cypher skill', () => {
  it('has spec-valid frontmatter whose name matches the folder', () => {
    const [, frontmatter] = readFileSync(join(skillDir, 'SKILL.md'), 'utf8').split('---');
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
