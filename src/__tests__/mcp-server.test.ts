import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Registry } from '../cli/registry.js';
import { packageRoot } from '../config/paths.js';
import { Engine } from '../engine/engine.js';
import { createMcpServer } from '../server/mcp-server.js';

let dir: string;
let client: Client;

const candidate = {
  id: 'squash-fixups',
  rule: 'Squash fixup commits before pushing a branch upstream',
  domain: 'git',
  tags: ['git'],
  trigger_patterns: ['git push'],
};

async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text: string }>)[0]!.text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const injected = async (): Promise<string[]> =>
  (await call('build_injection', { tool: 'none', input: 'git push origin' })).instinct_rules.map(
    (r: { id: string }) => r.id,
  );

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mcp-cp-server-'));
  const engine = new Engine({ contextsPath: join(packageRoot, 'contexts'), instinctsPath: dir });
  await engine.initialize();
  const server = createMcpServer({
    engine,
    registry: new Registry(dir),
    store: { path: dir, source: 'env' },
    version: '0.0.0-test',
  });
  client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
});

afterEach(async () => {
  await client.close();
  await rm(dir, { recursive: true, force: true });
});

describe('instinct lifecycle in a running server', () => {
  it('lists a stored instinct and injects it once approved', async () => {
    await call('store_instinct', candidate);
    expect((await call('list_instincts')).items).toMatchObject([{ id: candidate.id, active: false }]);
    expect(await injected()).toEqual([]);

    await call('approve_instinct', { id: candidate.id });
    expect(await injected()).toEqual([candidate.id]);
  });

  it('sees an approval made by the CLI', async () => {
    await call('store_instinct', candidate);
    await new Registry(dir).approve(candidate.id);
    expect(await injected()).toEqual([candidate.id]);
  });

  it('stops injecting an instinct that keeps getting negative outcomes', async () => {
    await call('store_instinct', candidate); // confidence 0.6, min_confidence 0.5
    await call('approve_instinct', { id: candidate.id });
    expect(await injected()).toEqual([candidate.id]);

    for (let i = 0; i < 2; i++) {
      const outcome = await call('record_outcome', { id: candidate.id, result: 'negative', delta: -0.1 });
      expect(outcome).toMatchObject({ id: candidate.id, outcomes: i + 1 });
    }
    expect(await injected()).toEqual([]);
  });

  it('counts each injection', async () => {
    await call('store_instinct', candidate);
    await call('approve_instinct', { id: candidate.id });
    await injected();
    await injected();
    expect((await call('list_instincts')).items).toMatchObject([{ usage_count: 2 }]);
  });

  it('keeps serving the last good store and says so when the file breaks', async () => {
    await call('store_instinct', candidate);
    await call('approve_instinct', { id: candidate.id });
    await injected();
    const path = join(dir, 'learned.instincts.yaml');
    const broken = (await readFile(path, 'utf-8')).replace('confidence: 0.6', 'confidence: 6');
    await writeFile(path, broken, 'utf-8');

    expect(await injected()).toEqual([candidate.id]);
    const listed = await call('list_instincts');
    expect(listed.total).toBe(1);
    expect(listed.load_error).toMatch(/confidence/);
    expect(await readFile(path, 'utf-8')).toBe(broken);
  });
});

describe('approve_instinct', () => {
  it('says when an approved instinct is still below its threshold', async () => {
    await call('store_instinct', { ...candidate, confidence: 0.3 });
    const approved = await call('approve_instinct', { id: candidate.id });
    expect(approved).toMatchObject({ active: true, confidence: 0.3 });
    expect(approved.warning).toMatch(/min_confidence/);
    expect(await injected()).toEqual([]);
  });
});
