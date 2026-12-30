import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parse } from 'yaml';
import { packageRoot } from '../config/paths.js';

/** Builds the bundle a release ships, unpacks it and runs what a client runs. */

let base: string;
let root: string;

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'mcp-cp-mcpb-')));
  root = join(base, 'bundle');
  const file = join(base, 'mcp-context-provider.mcpb');
  execFileSync('bash', [join(packageRoot, 'scripts/build-mcpb.sh'), file], { stdio: 'pipe' });
  execFileSync('unzip', ['-q', file, '-d', root]);
}, 120_000);

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

const json = async (path: string) => JSON.parse(await readFile(path, 'utf-8'));

describe('MCPB bundle', () => {
  it('ships only the optional Instill files from the client and hook directories', async () => {
    for (const path of [
      'hooks/instill-trigger.js',
      '.claude/skills/instill.md',
      '.agents/skills/instill/SKILL.md',
      'docs/guides/INSTALLATION.md',
    ]) {
      const source = await readFile(join(packageRoot, path), 'utf-8');
      expect(await readFile(join(root, path), 'utf-8')).toBe(source);
    }
    // A checkout can also contain settings, unrelated skills and private hooks.
    expect(await readdir(join(root, 'hooks'))).toEqual(['instill-trigger.js']);
    expect((await readdir(join(root, '.claude'), { recursive: true })).sort()).toEqual([
      'skills', join('skills', 'instill.md'),
    ]);
    expect((await readdir(join(root, '.agents'), { recursive: true })).sort()).toEqual([
      'skills', join('skills', 'instill'), join('skills', 'instill', 'SKILL.md'),
    ]);
  });

  it('declares the same Node minimum for the package, lockfile and MCPB runtime', async () => {
    const { engines } = await json(join(root, 'package.json'));
    const { packages } = await json(join(root, 'package-lock.json'));
    const { compatibility } = await json(join(root, 'manifest.json'));
    expect(engines.node).toBe('>=22.12.0');
    expect(packages[''].engines.node).toBe(engines.node);
    expect(compatibility.runtimes.node).toBe(engines.node);
  });

  it('starts from its manifest and keeps the store outside the bundle', async () => {
    const manifest = (await readFile(join(root, 'manifest.json'), 'utf-8'))
      .replaceAll('${__dirname}', root)
      .replaceAll('${HOME}', base);
    const { command, args, env } = JSON.parse(manifest).server.mcp_config;
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command,
        args,
        env: { PATH: process.env['PATH']!, HOME: base, ...env },
        // The worst case: here ./instincts would be the default store.
        cwd: root,
        stderr: 'ignore',
      }),
    );
    const { version } = await json(join(packageRoot, 'package.json'));
    expect(client.getServerVersion()?.version).toBe(version);
    const result = await client.callTool({ name: 'list_instincts', arguments: {} });
    const { store } = JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
    // An update replaces the bundle directory, and a store in it with it.
    expect(store.path).toBe(join(base, '.local/share/mcp-context-provider/instincts'));
    await client.close();
  }, 30_000);

  it('carries the version of package.json and only the contexts that are in git', async () => {
    const { version } = await json(join(packageRoot, 'package.json'));
    expect((await json(join(root, 'manifest.json'))).version).toBe(version);
    // contexts/ of a working copy can hold private files that git ignores.
    const tracked = execFileSync('git', ['ls-files', 'contexts'], { cwd: packageRoot, encoding: 'utf-8' });
    expect((await readdir(join(root, 'contexts'))).map((f) => `contexts/${f}`).sort()).toEqual(
      tracked.trim().split('\n').sort(),
    );
    expect(await readdir(root)).not.toContain('instincts');
  });
});

describe('MCP Registry entry', () => {
  it('is published by the release workflow, after the bundle is uploaded', async () => {
    const server = await json(join(packageRoot, 'server.json'));
    expect(server.description.length).toBeLessThanOrEqual(100); // registry limit
    const workflow = await readFile(join(packageRoot, '.github/workflows/release.yml'), 'utf-8');
    // A tag can be moved, and these jobs can write releases and registry entries.
    expect(workflow.match(/uses: (?!\S+@[0-9a-f]{40} ).*/g)).toBeNull();
    const { jobs } = parse(workflow);
    const job = jobs['publish-mcp-registry'];
    expect(job.needs).toBe('create-release');
    // Its own permissions: the workflow default could write to the repository.
    expect(job.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    // The registry name is part of the lookup URL and has to follow server.json.
    expect(job.steps.at(-1).run).toContain(server.name.replace('/', '%2F'));
  });
});
