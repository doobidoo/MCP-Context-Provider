#!/usr/bin/env node
/**
 * Start command of the Claude Code plugin.
 *
 * dist/ is not in the repository. Claude Code installs node_modules for a
 * plugin but runs no build, so the first start of each installed version
 * compiles the server. Later starts find dist/ and go straight to it.
 *
 * ponytail: relies on that install including devDependencies (typescript), seen
 * with Claude Code 2.1.358 but not documented. If it stops, make typescript a
 * dependency or check in a bundle.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, 'dist');
const entry = join(dist, 'server', 'index.js');

if (!existsSync(entry)) build();
await import(pathToFileURL(entry).href);

function build() {
  const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) {
    fail(`dependencies are missing. Run "npm ci" in ${root} and restart Claude Code.`);
  }

  // Compiled next to dist/ and renamed, so that a second session starting
  // meanwhile never sees half a build.
  const partial = `${dist}.partial-${process.pid}`;
  // stdout is the MCP channel; compiler output goes to stderr.
  const result = spawnSync(process.execPath, [tsc, '-p', root, '--outDir', partial], {
    stdio: ['ignore', 2, 2],
  });
  if (result.status !== 0) {
    rmSync(partial, { recursive: true, force: true });
    fail('the build failed, see above.');
  }
  try {
    renameSync(partial, dist);
  } catch (err) {
    rmSync(partial, { recursive: true, force: true });
    // The other session was faster; its build is the same.
    if (!existsSync(entry)) throw err;
  }
}

function fail(message) {
  console.error(`[mcp-cp] cannot start the plugin: ${message}`);
  process.exit(1);
}
