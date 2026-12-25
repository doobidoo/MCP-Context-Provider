# CLAUDE.md — mcp-context-provider (v2.0 beta)

> Clean rewrite from Python v1.8.x to TypeScript.

## Architecture

Two core concepts:

- **Contexts** (static): 200–1000 tokens, manually authored, always injected at full confidence
- **Instincts** (learned): 20–80 tokens, distilled from sessions, confidence-scored (0.0–1.0), human-approved

Four subsystems:

- **Engine** — loads, matches, and merges contexts + instincts into injection payloads
- **MCP Server** (`src/server/index.ts`) — stdio + HTTP transport
- **CLI** (`mcp-cp`) — approval registry for instinct lifecycle management
- **Memory Bridge** — syncs instincts and contexts to mcp-memory-service via HTTP API

## Project Structure

```
src/
  server/             MCP Server (stdio + HTTP transport)
    index.ts          Entry point: configuration, startup log, transport selection
    mcp-server.ts     createMcpServer(): tool list and tool handlers
    http.ts           HTTP mode: one MCP server per request, Host check, API key
  types/              TypeScript type definitions
    instinct.ts       Instinct, OutcomeEntry, InstinctCandidate, InstinctQuery
    context.ts        Context, StoreTrigger, RetrieveTrigger, ContextMetadata
    index.ts          Re-exports
  schema/             Zod validation schemas
    instinct.schema.ts
    context.schema.ts
  config/             Path resolution
    paths.ts          Store/contexts path resolution (shared by server + CLI)
  engine/             Core engines
    engine.ts         Unified Engine (contexts + instincts + memory bridge)
    context-loader.ts JSON context discovery + validation
    context-matcher.ts Tool-pattern matching with glob support
    instinct-loader.ts YAML load/save with Zod validation
    instinct-matcher.ts Regex trigger-pattern matching
  bridge/             Memory Bridge (mcp-memory-service integration)
    types.ts          IMemoryBridge interface, config, response types
    http-bridge.ts    HTTP implementation (fetch-based, zero deps)
    sync.ts           Bidirectional YAML ↔ Memory sync
    context-sync.ts   Bidirectional context ↔ Memory sync (push/pull)
    context-writer.ts Validates and writes pulled contexts to CONTEXTS_PATH
  cli/                Approval Registry CLI (mcp-cp)
    index.ts          CLI entry point + argument parser
    registry.ts       approve/reject/tune/outcome/remove operations
    formatter.ts      ANSI terminal formatting

plugin/server.mjs     Start command of the Claude Code plugin; compiles dist/ on first start
mcpb/manifest.json    Manifest of the MCPB bundle; the build sets the version
scripts/build-mcpb.sh Builds the bundle a release ships
server.json           MCP Registry entry; release.yml adds version, URL and hash
hooks/                Claude Code hooks
  instill-trigger.js  Auto-detect corrections/failures → nudge /instill
instincts/            learned.instincts.yaml — the one instinct store
contexts/             JSON context files (*_context.json)
.claude/skills/       Claude Code skills
  instill.md          /instill — distill instincts from session
```

## Commands

```bash
# Build & Test
npm run build     # Compile TypeScript
npm run dev       # Watch mode
npm run lint      # Type-check only
npm test          # Run tests (vitest)

# Run MCP Server
npm start              # stdio transport (default)
npm run start:http     # HTTP transport on port 3100

# CLI — Instinct Registry
mcp-cp list                          # List all instincts
mcp-cp show <id>                     # Detail view
mcp-cp approve <id>                  # Human approval
mcp-cp reject <id>                   # Deactivate
mcp-cp tune <id> --confidence 0.8    # Tune parameters
mcp-cp outcome <id> + "note"         # Record positive outcome
```

## MCP Server

The server exposes these tools via MCP protocol (not exhaustive — see `src/server/mcp-server.ts` for the full list):

| Tool | Description |
|------|-------------|
| `get_tool_context` | Get complete context for a tool category |
| `get_syntax_rules` | Get syntax-specific rules for a tool |
| `list_available_contexts` | List all loaded contexts |
| `apply_auto_corrections` | Apply correction patterns to text |
| `build_injection` | Combined context + instinct injection payload |
| `list_instincts` | List all instincts with confidence scores + resolved store path |
| `sync_contexts` | Push all loaded contexts to the memory service |
| `restore_contexts` | Pull contexts from the memory service into `CONTEXTS_PATH` |

### Transport Modes

**stdio** (default) — for Claude Desktop and Claude Code:
```json
{
  "command": "node",
  "args": ["/absolute/path/to/mcp-context-provider/dist/server/index.js"],
  "env": {
    "CONTEXTS_PATH": "/absolute/path/to/mcp-context-provider/contexts",
    "INSTINCTS_PATH": "/absolute/path/to/mcp-context-provider/instincts"
  }
}
```

> **Note:** `INSTINCTS_PATH` and `CONTEXTS_PATH` are optional overrides. Without
> them the store resolves to a user-level directory that does not depend on the
> launch CWD (see Store Resolution below) — Claude Code does not support the
> `cwd` field in MCP server configs, so a CWD-relative default would land
> wherever the host happened to start the process. If you do set them, use
> absolute paths.

**HTTP** — for remote deployment or multi-client scenarios:
```json
{
  "command": "node",
  "args": ["/absolute/path/to/mcp-context-provider/dist/server/index.js", "--http"],
  "env": {
    "MCP_SERVER_PORT": "3100"
  }
}
```

Endpoints: `POST /mcp` (MCP protocol), `GET /health` (status check). Binds to
loopback; `MCP_SERVER_HOST` opens it up and then requires `MCP_SERVER_API_KEY`.

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `CONTEXTS_PATH` | packaged `contexts/` | Path to `*_context.json` files |
| `INSTINCTS_PATH` | `~/.local/share/mcp-context-provider/instincts` | Directory holding `learned.instincts.yaml` |
| `MEMORY_BRIDGE_URL` | (none) | Memory service base URL (enables bridge) |
| `MEMORY_BRIDGE_API_KEY` | (none) | API key for memory service |
| `MCP_SERVER_PORT` | `3100` | HTTP server port (only with `--http`) |
| `MCP_SERVER_HOST` | `127.0.0.1` | Address the HTTP server binds to. Anything but loopback requires `MCP_SERVER_API_KEY` |
| `MCP_SERVER_API_KEY` | (none) | HTTP clients must send it as `Authorization: Bearer <key>` |

## Store Resolution

`src/config/paths.ts` is the single source of truth, used by both the server and
the CLI so they can never diverge onto different stores.

Instincts: `INSTINCTS_PATH` → `./instincts` (only when CWD is an
`mcp-context-provider` checkout) → `$XDG_DATA_HOME/mcp-context-provider/instincts`
→ `~/.local/share/mcp-context-provider/instincts`.

Contexts: `CONTEXTS_PATH` → `./contexts` (same checkout condition) → the
`contexts/` directory shipped with the package.

Both resolved paths are logged to stderr at startup (stdout is the JSON-RPC
channel on stdio transport — never log there). The instincts path is also
exposed via `list_instincts` (`store.path`, `store.resolved_from`), the `/health`
payload, and `mcp-cp path`. A store inside a foreign git working tree triggers a
startup warning.

### One store file

`learned.instincts.yaml` is the single source. `src/config/paths.ts` exports
`CANONICAL_INSTINCTS_FILE`; `Engine.initialize()` and `Registry.listAll()`
return `unloadedFiles` naming every other `*.instincts.yaml` in the directory,
which the server logs at startup and `mcp-cp list` prints. Merge them with
`mcp-cp import`, which always writes to the canonical file.

## Key Types

- `Instinct` — Learned rule with confidence scoring + outcome tracking
- `Context` — Static context with tool-matching + triggers
- `Engine` — Unified coordinator for contexts + instincts + memory bridge
- `IMemoryBridge` — Interface for memory service integration
- `Registry` — Programmatic instinct lifecycle management

## Conventions

- IDs: kebab-case (`git-conventional-commits`)
- Confidence: 0.0–1.0, default min_confidence: 0.5
- One store file: `learned.instincts.yaml`; other `*.instincts.yaml` in the directory are reported, never loaded
- JSON context files: `*_context.json`
- Instincts stored via `store_instinct` start inactive; approval sets `approved_by: human` and `active: true`. Injection checks `active` and confidence, not `approved_by`
- Rules must be 20–80 tokens (Zod enforced: 5–120 soft range)
- Memory Bridge uses `X-API-Key` header for auth

## Skills

- `/instill` — distill instincts from a session (global skill, works in any project)

### Skill Installation

Install globally as a symlink (directory-per-skill convention):

```bash
mkdir -p ~/.claude/skills/instill
ln -s /path/to/mcp-context-provider/.claude/skills/instill.md ~/.claude/skills/instill/SKILL.md
```

## Hooks

### Instill Auto-Trigger (`hooks/instill-trigger.js`)

A hybrid Claude Code hook that monitors sessions for "mistake signals" and nudges Claude to suggest `/instill` when a threshold is reached.

**Hook events:** `UserPromptSubmit`, `PostToolUse`

**Detection:**
- **Corrections** (UserPromptSubmit) — 20+ regex patterns detect "no not that", "that's wrong", "still broken", explicit preferences, frustration signals; false-positive filtering excludes questions and uncertainty
- **Tool failures** (PostToolUse) — exit codes, tracebacks, permission errors on Bash/Edit/Write; benign patterns (no files found, nothing to commit, already exists) are excluded

**Scoring:**
- Corrections weighted 1.5x, tool failures 0.5x
- Combined threshold: 3.0 (configurable via `CONFIG` object)
- Max 1 nudge per session
- Per-session state stored in `/tmp/claude-instill-<session_id>.json`

**Installation:**

```bash
mkdir -p ~/.claude/hooks/core
cp hooks/instill-trigger.js ~/.claude/hooks/core/instill-trigger.js
```

Register in `~/.claude/settings.json` under both `UserPromptSubmit` and `PostToolUse`:

```json
{
  "type": "command",
  "command": "node --no-warnings \"$HOME/.claude/hooks/core/instill-trigger.js\"",
  "timeout": 3
}
```

**Output:** JSON `{ "systemMessage": "..." }` when threshold is met, silent otherwise.

## Development Processes

### Agents (`.claude/agents/`)

| Agent | Purpose |
|-------|---------|
| `changelog-archival.md` | Archive old changelog entries when rotating major versions |
| `github-release-manager.md` | Version bump, changelog update, release PR, tag, GitHub release |

### Directives (`.claude/directives/`)

| Directive | Purpose |
|-----------|---------|
| `version-management.md` | Semver policy, two-file sync (package.json + VERSION), changelog format |

### Release Workflow

1. Use the **Release Manager agent** (`.claude/agents/github-release-manager.md`)
   — never bump versions manually. It is this repository's own agent; a global
   agent of the same name written for another project does not apply here
2. Version lives in two files: `package.json` and `VERSION` (must always match)
3. The release commit reaches `main` through a pull request; the tag
   `vX.Y.Z[-pre.N]` goes on the merged commit
4. GitHub is primary. A push or PR to `main` runs `.github/workflows/ci.yml`
   (lint, build, test, JSON validation of `contexts/*.json`, secret scan). A
   `v*` tag push runs `.github/workflows/release.yml`: lint, build and test
   again, then `gh release create` with generated notes. `-alpha` tags are
   marked pre-release; every other tag, beta and rc included, becomes the
   "Latest" release shown on the repository page. The release carries the MCPB
   bundle (`scripts/build-mcpb.sh`), and the job `publish-mcp-registry` enters
   it in the MCP Registry. The npm publish job in that workflow is commented
   out, so there is no npm package.
5. Docs deploy to GitHub Pages via `.github/workflows/docs.yml` on changes to
   `docs/**` or `mkdocs.yml` on `main`.
6. Current phase: **beta** — see `CHANGELOG.md` for the latest release and the
   directive for phase progression
