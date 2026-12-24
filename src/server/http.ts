/**
 * HTTP mode: the MCP endpoint and the health check.
 *
 * Stateless. Every request gets its own MCP server and transport, because an
 * SDK server refuses a second transport while the first is open; the engine
 * behind them is shared.
 *
 * Without an API key the server is for this machine only: it binds to loopback
 * and accepts only loopback Host headers, so that a website cannot reach it by
 * pointing its own domain at 127.0.0.1. With a key, the key decides.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import {
  createServer as createNodeServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import type { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export interface HttpServerOptions {
  /** Called once per MCP request. */
  createServer: () => McpServer;
  version: string;
  /** Details for /health. Names local paths, so not for anonymous callers. */
  health: Record<string, unknown>;
  /** Required as `Authorization: Bearer <key>` when set. */
  apiKey?: string | undefined;
}

/** Throw when the server would offer its write tools to a network unprotected. */
export function assertSafeBinding(host: string, apiKey: string | undefined): void {
  if (apiKey || LOOPBACK.has(host)) return;
  throw new Error(
    `MCP_SERVER_HOST=${host} makes the server reachable from other machines. ` +
      'Set MCP_SERVER_API_KEY as well, or leave MCP_SERVER_HOST out to serve this machine only.',
  );
}

export function createHttpServer(options: HttpServerOptions): HttpServer {
  return createNodeServer((req, res) => {
    handle(req, res, options).catch((err) => {
      console.error('[mcp-cp] HTTP request failed:', err);
      if (res.headersSent) res.end();
      else sendJson(res, 500, { error: 'Internal server error' });
    });
  });
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  options: HttpServerOptions,
): Promise<void> {
  if (!options.apiKey && !hasLoopbackHost(req)) {
    return sendJson(res, 403, { error: 'Host not allowed' });
  }
  const authorized = !options.apiKey || hasKey(req, options.apiKey);

  if (req.method === 'GET' && req.url === '/health') {
    return sendJson(res, 200, {
      status: 'ok',
      version: options.version,
      ...(authorized && options.health),
    });
  }
  if (!authorized) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    return sendJson(res, 401, { error: 'Missing or wrong API key' });
  }
  if (req.url !== '/mcp' && req.url !== '/') {
    return sendJson(res, 404, { error: 'Not found' });
  }
  // GET would open a stream for server-initiated messages and DELETE would end
  // a session. This server has neither.
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const server = options.createServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res);
}

function hasLoopbackHost(req: IncomingMessage): boolean {
  try {
    return LOOPBACK.has(new URL(`http://${req.headers.host}`).hostname);
  } catch {
    return false;
  }
}

function hasKey(req: IncomingMessage, apiKey: string): boolean {
  // Hashed first: timingSafeEqual needs equal lengths.
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(req.headers.authorization ?? ''), digest(`Bearer ${apiKey}`));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
