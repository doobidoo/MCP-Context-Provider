import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cp, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { packageRoot } from '../config/paths.js';

/**
 * A plugin install is a checkout plus node_modules, without dist/. The launch
 * command is taken from the manifest, so this runs what Claude Code runs.
 */

let base: string;
let root: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'mcp-cp-plugin-'));
  root = join(base, 'plugin');
  for (const entry of ['.claude-plugin', 'contexts', 'instincts', 'package.json', 'plugin', 'src', 'tsconfig.json']) {
    await cp(join(packageRoot, entry), join(root, entry), {
      recursive: true,
      filter: (path) => !path.includes('__tests__') && !path.includes('learned.instincts'),
    });
  }
  await symlink(join(packageRoot, 'node_modules'), join(root, 'node_modules'));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function launch(): Promise<Client> {
  const manifest = await readFile(join(root, '.claude-plugin/plugin.json'), 'utf-8');
  const { command, args, env } = JSON.parse(
    manifest.replaceAll('${CLAUDE_PLUGIN_ROOT}', root),
  ).mcpServers['context-provider'];
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command,
      args,
      env: { PATH: process.env['PATH']!, HOME: base, ...env },
      cwd: base,
      stderr: 'ignore',
    }),
  );
  return client;
}

describe('plugin install without dist/', () => {
  it('starts, also from two sessions at once, and keeps the store outside the plugin', async () => {
    const clients = await Promise.all([launch(), launch()]);
    for (const client of clients) {
      const result = await client.callTool({ name: 'list_instincts', arguments: {} });
      const { store } = JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
      // An update replaces the plugin directory, and a store in it with it.
      expect(store.path).toBe(join(base, '.local/share/mcp-context-provider/instincts'));
      await client.close();
    }
    expect((await readdir(root)).filter((f) => f.startsWith('dist'))).toEqual(['dist']);
  }, 60_000);
});
