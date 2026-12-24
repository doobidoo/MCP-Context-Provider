#!/usr/bin/env node
/**
 * MCP Context Provider Server v2
 *
 * Exposes the V2 Engine as an MCP server with stdio (default)
 * or HTTP transport (--http flag).
 *
 * Usage:
 *   node dist/server/index.js          # stdio transport
 *   node dist/server/index.js --http   # HTTP on MCP_SERVER_PORT (default 3100)
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CANONICAL_INSTINCTS_FILE,
  foreignGitTreeWarning,
  packageRoot,
  resolveContextsPath,
  resolveInstinctsPath,
} from '../config/paths.js';
import { Engine } from '../engine/engine.js';
import { Registry } from '../cli/registry.js';
import { createMcpServer } from './mcp-server.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const CONTEXTS = resolveContextsPath();
const INSTINCTS = resolveInstinctsPath();
const MEMORY_BRIDGE_URL = process.env['MEMORY_BRIDGE_URL'];
const MEMORY_BRIDGE_API_KEY = process.env['MEMORY_BRIDGE_API_KEY'];
const SERVER_PORT = parseInt(process.env['MCP_SERVER_PORT'] ?? '3100', 10);
const USE_HTTP = process.argv.includes('--http');
// Default: auto-repair is ON. Set MCP_CP_AUTO_REPAIR=0 to keep loader
// side-effect free (in-memory corrections only, no disk writes).
const AUTO_REPAIR = (process.env['MCP_CP_AUTO_REPAIR'] ?? '1') !== '0';

// ---------------------------------------------------------------------------
// Engine setup
// ---------------------------------------------------------------------------

const registry = new Registry(INSTINCTS.path);

const engine = new Engine({
  contextsPath: CONTEXTS.path,
  instinctsPath: INSTINCTS.path,
  memoryBridge: MEMORY_BRIDGE_URL
    ? { baseUrl: MEMORY_BRIDGE_URL, apiKey: MEMORY_BRIDGE_API_KEY }
    : undefined,
  autoRepair: AUTO_REPAIR,
});

// ---------------------------------------------------------------------------
// MCP Server definition
// ---------------------------------------------------------------------------

const SERVER_VERSION = ((): string => {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(join(packageRoot, 'package.json'), 'utf-8'),
    );
    const version = (manifest as { version?: unknown }).version;
    return typeof version === 'string' ? version : '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

const createServerInstance = () =>
  createMcpServer({ engine, registry, store: INSTINCTS, version: SERVER_VERSION });

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

async function main() {
  // Make the resolved store visible before anything else: a store nobody can
  // locate is a store nobody can trust (Codeberg issue #1).
  console.error(`[mcp-cp] v${SERVER_VERSION}`);
  console.error(`[mcp-cp] contexts:  ${CONTEXTS.path}  (${CONTEXTS.source})`);
  console.error(
    `[mcp-cp] instincts: ${INSTINCTS.path}  (${INSTINCTS.source}${
      INSTINCTS.source === 'repo-cwd' ? ' — development store, not the user-level one' : ''
    })`,
  );

  const gitWarning = foreignGitTreeWarning(INSTINCTS.path);
  if (gitWarning) console.error(`[mcp-cp] warning: ${gitWarning}`);

  // The instincts store is user data and may not exist yet on a fresh install.
  await mkdir(INSTINCTS.path, { recursive: true }).catch(() => undefined);

  // Initialize engine
  const result = await engine.initialize();
  const info = `Engine loaded: ${result.contextsLoaded} contexts, ${result.instinctsLoaded} instincts`;
  console.error(info);

  if (result.repairs.length > 0) {
    const totalFixes = result.repairs.reduce(
      (sum, r) => sum + r.repairs.length,
      0,
    );
    const mode = AUTO_REPAIR ? 'auto-repaired on disk (.bak kept)' : 'in-memory only — set MCP_CP_AUTO_REPAIR=1 to persist';
    console.error(
      `[mcp-cp] Auto-corrected ${totalFixes} issue(s) across ${result.repairs.length} file(s) — ${mode}:`,
    );
    for (const r of result.repairs) {
      const tag = r.persisted ? '✓ persisted' : '~ in-memory';
      console.error(`  ${tag}  ${r.file}`);
      for (const action of r.repairs) {
        console.error(`      · ${action.kind}: ${action.detail}`);
      }
    }
  }

  if (result.unloadedFiles.length > 0) {
    console.error(
      `[mcp-cp] warning: ${result.unloadedFiles.length} further instinct file(s) in the store are NOT loaded:`,
    );
    for (const f of result.unloadedFiles) console.error(`    - ${f}`);
    console.error(
      `  The store has one source: ${CANONICAL_INSTINCTS_FILE}. Merge the rest with:`,
    );
    for (const f of result.unloadedFiles) {
      console.error(`    mcp-cp import ${join(INSTINCTS.path, f)}`);
    }
  }

  if (result.errors.length > 0) {
    console.error(`[mcp-cp] ${result.errors.length} unrecoverable load error(s):`);
    for (const e of result.errors) {
      console.error(`  ⚠️  ${e.file}: ${e.error}`);
    }
    console.error(
      '  → These files were skipped. Fix them manually and restart.',
    );
  }

  // Connect memory bridge if configured
  if (MEMORY_BRIDGE_URL) {
    const connected = await engine.connectMemory();
    console.error(`Memory bridge: ${connected ? 'connected' : 'not available'}`);
  }

  const server = createServerInstance();
  if (USE_HTTP) {
    // HTTP transport (Streamable HTTP)
    const httpServer = createServer(async (req, res) => {
      // Health check
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            version: SERVER_VERSION,
            contexts_path: CONTEXTS.path,
            instincts_path: INSTINCTS.path,
            instincts_path_resolved_from: INSTINCTS.source,
            ...result,
          }),
        );
        return;
      }

      // MCP endpoint
      if (req.url === '/mcp' || req.url === '/') {
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        await server.connect(transport);
        await transport.handleRequest(req, res);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    httpServer.listen(SERVER_PORT, () => {
      console.error(`MCP Context Provider listening on http://localhost:${SERVER_PORT}`);
      console.error(`  MCP endpoint: http://localhost:${SERVER_PORT}/mcp`);
      console.error(`  Health check: http://localhost:${SERVER_PORT}/health`);
    });
  } else {
    // stdio transport (default)
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('MCP Context Provider running on stdio');
  }
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
