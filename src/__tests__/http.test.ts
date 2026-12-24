import { describe, it, expect, afterEach } from 'vitest';
import { request, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Registry } from '../cli/registry.js';
import { packageRoot } from '../config/paths.js';
import { Engine } from '../engine/engine.js';
import { assertSafeBinding, createHttpServer } from '../server/http.js';
import { createMcpServer } from '../server/mcp-server.js';

let http: HttpServer | undefined;

async function start(apiKey?: string): Promise<number> {
  const engine = new Engine({ contextsPath: join(packageRoot, 'contexts'), instinctsPath: '/nonexistent' });
  await engine.initialize();
  http = createHttpServer({
    createServer: () =>
      createMcpServer({
        engine,
        registry: new Registry('/nonexistent'),
        store: { path: '/nonexistent', source: 'env' },
        version: '0.0.0-test',
      }),
    version: '0.0.0-test',
    health: { instincts_path: '/nonexistent' },
    apiKey,
  });
  await new Promise<void>((resolve) => http!.listen(0, '127.0.0.1', resolve));
  return (http.address() as AddressInfo).port;
}

afterEach(async () => {
  http?.closeAllConnections();
  await new Promise((resolve) => (http ? http.close(resolve) : resolve(undefined)));
  http = undefined;
});

/** node:http, because fetch does not let a caller set the Host header. */
function send(
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'POST',
        path: options.path ?? '/mcp',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...options.headers,
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode!, body }));
      },
    );
    req.on('error', reject);
    if ((options.method ?? 'POST') === 'POST') {
      req.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
    }
    req.end();
  });
}

describe('HTTP mode', () => {
  it('answers one request after another, and several at once', async () => {
    const port = await start();
    for (let i = 0; i < 3; i++) expect((await send(port)).status).toBe(200);
    const parallel = await Promise.all(Array.from({ length: 10 }, () => send(port)));
    expect(parallel.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(parallel[9]!.body).toContain('get_tool_context');
  });

  it('serves two SDK clients at the same time', async () => {
    const url = new URL(`http://127.0.0.1:${await start()}/mcp`);
    const clients = [1, 2].map(() => new Client({ name: 'test', version: '1' }));
    await Promise.all(clients.map((c) => c.connect(new StreamableHTTPClientTransport(url))));
    const lists = await Promise.all(clients.map((c) => c.listTools()));
    expect(lists.every((l) => l.tools.length > 10)).toBe(true);
    await Promise.all(clients.map((c) => c.close()));
  });

  it('refuses GET and DELETE on the endpoint: there are no sessions', async () => {
    const port = await start();
    expect((await send(port, { method: 'GET' })).status).toBe(405);
    expect((await send(port, { method: 'DELETE' })).status).toBe(405);
  });

  it('rejects a foreign Host header, which is what DNS rebinding sends', async () => {
    const port = await start();
    expect((await send(port, { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await send(port, { headers: { host: `localhost:${port}` } })).status).toBe(200);
  });
});

describe('HTTP mode with an API key', () => {
  it('requires the key as a bearer token, whatever the Host', async () => {
    const port = await start('s3cret');
    const headers = { host: 'context.example' };
    expect((await send(port, { headers })).status).toBe(401);
    expect((await send(port, { headers: { ...headers, authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await send(port, { headers: { ...headers, authorization: 'Bearer s3cret' } })).status).toBe(200);
  });

  it('keeps local paths out of an unauthenticated health check', async () => {
    const port = await start('s3cret');
    const open = await send(port, { method: 'GET', path: '/health' });
    expect(JSON.parse(open.body)).toEqual({ status: 'ok', version: '0.0.0-test' });
    const authed = await send(port, {
      method: 'GET',
      path: '/health',
      headers: { authorization: 'Bearer s3cret' },
    });
    expect(JSON.parse(authed.body)).toHaveProperty('instincts_path');
  });
});

describe('assertSafeBinding', () => {
  it('allows loopback without a key, everything else only with one', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1']) {
      expect(() => assertSafeBinding(host, undefined)).not.toThrow();
    }
    expect(() => assertSafeBinding('0.0.0.0', undefined)).toThrow(/MCP_SERVER_API_KEY/);
    expect(() => assertSafeBinding('0.0.0.0', 's3cret')).not.toThrow();
  });
});
