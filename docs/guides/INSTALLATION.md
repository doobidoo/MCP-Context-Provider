# Installation

Claude Desktop only: download `mcp-context-provider.mcpb` from the
[latest release](https://github.com/doobidoo/MCP-Context-Provider/releases/latest)
and open it. For Claude Code or Codex you can also
[install Instill from the bundle](#install-globally) without building the server.

## Requirements

- Node.js 22.12.0 or later for the server, including the MCPB runtime.
  The SDK's locked dependency `@hono/node-server` requires this minimum.
- npm for source installs.

## Install & Build

```bash
git clone https://github.com/doobidoo/MCP-Context-Provider.git
cd MCP-Context-Provider
npm install
npm run build
```

Verify:

```bash
npm test          # all tests should pass
npm start         # Should print "Engine loaded: N contexts, N instincts"
```

## Global Installation (Recommended)

The Context Provider is designed to work **across all your projects** - it provides persistent rules for tools like Git, Terraform, Azure, DokuWiki regardless of which repo you're in. Global installation is the recommended setup.

```bash
cd MCP-Context-Provider
npm link
```

This installs two global commands:

- `mcp-context-provider` — run the MCP server directly
- `mcp-cp` — manage instincts (list, approve, reject, tune)

### Configure for Claude Code (Global)

Add to your global `~/.claude.json` under `mcpServers`:

```json
{
  "mcpServers": {
    "context-provider": {
      "command": "node",
      "args": ["/path/to/MCP-Context-Provider/dist/server/index.js"],
      "env": {
        "CONTEXTS_PATH": "/path/to/MCP-Context-Provider/contexts",
        "INSTINCTS_PATH": "/path/to/MCP-Context-Provider/instincts"
      }
    }
  }
}
```

Replace `/path/to/MCP-Context-Provider` with your actual installation path. This makes the context provider available in **every Claude Code session**, regardless of which project you open.

### Configure for Claude Desktop (Global)

Update your `claude_desktop_config.json`:

| Platform | Config Location |
|----------|----------------|
| macOS | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Linux | `~/.config/claude/claude_desktop_config.json` |
| Windows | `%APPDATA%\Claude\claude_desktop_config.json` |

```json
{
  "mcpServers": {
    "context-provider": {
      "command": "node",
      "args": ["/path/to/MCP-Context-Provider/dist/server/index.js"],
      "env": {
        "CONTEXTS_PATH": "/path/to/MCP-Context-Provider/contexts",
        "INSTINCTS_PATH": "/path/to/MCP-Context-Provider/instincts"
      }
    }
  }
}
```

Restart Claude Desktop after saving the configuration.

## Per-Project Installation (Alternative)

If you only want the context provider in a specific project, add a `.mcp.json` to your project root:

```json
{
  "mcpServers": {
    "context-provider": {
      "command": "node",
      "args": ["/path/to/MCP-Context-Provider/dist/server/index.js"],
      "env": {
        "CONTEXTS_PATH": "/path/to/MCP-Context-Provider/contexts",
        "INSTINCTS_PATH": "/path/to/MCP-Context-Provider/instincts"
      }
    }
  }
}
```

## Claude Code Plugin (Alternative)

The repository is also a Claude Code plugin marketplace:

```bash
/plugin marketplace add doobidoo/MCP-Context-Provider
/plugin install context-provider@mcp-context-provider
```

There is no config file to edit and nothing to build. Claude Code installs the
dependencies, and the first start of each version compiles the server, which
takes a few seconds. If npm was not available during the install, the server log
names the command to run. A marketplace added from a local checkout is the
exception: the plugin runs in place there, so run `npm ci` in the checkout first.

Instincts are kept in the user-level store, `~/.local/share/mcp-context-provider/instincts`,
so they survive plugin updates. Up to beta.4 the plugin kept them in its own
directory. If you used it then, start the new version once and merge the old
file, with both directories below
`~/.claude/plugins/cache/mcp-context-provider/context-provider/`:

```bash
node <new version>/dist/cli/index.js import <old version>/instincts/learned.instincts.yaml
```

## The `/instill` Skill

Use `/instill` in Claude Code or `$instill` in Codex to extract reusable rules
from your current session. Review proposed rules before saving them.

### What it does

1. **Analyzes your session** for repeated corrections, explicit preferences, workflow patterns
2. **Extracts candidates** as compact rules (20-80 tokens each)
3. **Presents them for review** with an interactive prompt:

```
## Instinct Candidates (3 found)

### 1. `no-em-dash`
> domain: writing | confidence: 0.7

**Rule:** "Never use em-dash (—). Use colon, comma, semicolon, or rephrase."
**Triggers:** `—`, `em-dash`

### 2. `terraform-snake-case`
> domain: terraform | confidence: 0.8

**Rule:** "All Terraform resource names must use snake_case, never camelCase."
**Triggers:** `resource`, `terraform`

**Reply with:** a (accept all) | 1,2 (accept specific) | e1 (edit) | r (reject all)
```

4. **Saves accepted instincts** to `learned.instincts.yaml` in the resolved store (`mcp-cp path` prints it)
5. Instincts are automatically injected in future sessions when their trigger patterns match

!!! note "What decides whether an instinct is injected"
    A candidate stored through `store_instinct` starts inactive; `approve_instinct` or `mcp-cp approve` activates it. At injection time the server checks `active` and the confidence against `min_confidence`. `approved_by` records who approved an entry and is not checked. `active` defaults to `true`, so an entry added to the YAML by hand without `active: false` is live immediately.

### Install globally

Start in the checkout root or extract the optional files from the downloaded
MCPB (a ZIP archive). Opening the bundle in Claude Desktop does not register
skills or hooks in other clients. To extract the files, run these commands
in a POSIX shell from the download directory.

```bash
dest="$HOME/.local/share/mcp-context-provider/instill"
mkdir -p "$dest"
unzip mcp-context-provider.mcpb \
  .claude/skills/instill.md .agents/skills/instill/SKILL.md \
  hooks/instill-trigger.js docs/guides/INSTALLATION.md -d "$dest"
cd "$dest"
```

Keep this directory for the skill links. Repeat the extraction to update
them, reviewing any replacement prompts. Bundles through 2.0.0-beta.6
lack these files. For those versions use a current checkout.

Run the pair for your client. If a skill is already installed, check its
target before replacing it.

```bash
# Claude Code
mkdir -p ~/.claude/skills/instill
ln -s "$PWD/.claude/skills/instill.md" ~/.claude/skills/instill/SKILL.md

# Codex
mkdir -p ~/.agents/skills/instill
ln -s "$PWD/.agents/skills/instill/SKILL.md" ~/.agents/skills/instill/SKILL.md
```

In a new session, use `/instill git` in Claude Code or `$instill git` in
Codex to review a particular topic. If the skill is missing, check for a
disabled skill in the client's settings.

### Optional Instill trigger

The standalone hook recognizes English and German corrections and tool failures.
Two corrections, six failures, or one correction and three failures reach the
threshold. The hook adds a suggestion to the conversation context once per
session. The client may offer a review at a natural pause. The hook never
writes to the rule store.

The standalone hook uses only Node.js built-ins and also runs on Node.js
20.20.2. The server still requires 22.12.0 or later. Run the copy command
from the same directory as the skill installation and make sure `node` is
on the client's PATH.

Merge each entry into the corresponding event array, keeping your other
hooks. Replace any older Instill registration to avoid counting an event
twice. Refresh the copied file after an upgrade.

#### Claude Code

```bash
mkdir -p ~/.claude/hooks
cp hooks/instill-trigger.js ~/.claude/hooks/
```

In `~/.claude/settings.json`, use [PostToolUseFailure](https://code.claude.com/docs/en/hooks#posttoolusefailure)
for failed calls. Existing commands without a client argument default to Claude.

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node \"$HOME/.claude/hooks/instill-trigger.js\" claude", "timeout": 3 }] }],
    "PostToolUseFailure": [{
      "matcher": "^(Bash|Edit|Write)$",
      "hooks": [{ "type": "command", "command": "node \"$HOME/.claude/hooks/instill-trigger.js\" claude", "timeout": 3 }]
    }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "node \"$HOME/.claude/hooks/instill-trigger.js\" claude", "timeout": 3 }] }]
  }
}
```

#### Codex

```bash
mkdir -p ~/.codex/hooks
cp hooks/instill-trigger.js ~/.codex/hooks/
```

In `~/.codex/hooks.json`, use [PostToolUse](https://developers.openai.com/codex/hooks/)
for shell results and patches. Review the three commands in `/hooks` before
trusting them. Codex skips untrusted hooks.

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node \"$HOME/.codex/hooks/instill-trigger.js\" codex", "timeout": 3 }] }],
    "PostToolUse": [{
      "matcher": "^(Bash|apply_patch)$",
      "hooks": [{ "type": "command", "command": "node \"$HOME/.codex/hooks/instill-trigger.js\" codex", "timeout": 3 }]
    }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "node \"$HOME/.codex/hooks/instill-trigger.js\" codex", "timeout": 3 }] }]
  }
}
```

#### State and removal

Only signal codes and a notification marker go into a private temporary
directory keyed by a hash of the client and session ID. No prompt excerpts,
commands or tool output are saved. `SessionEnd` removes the state. An abrupt
exit may leave that temporary directory behind. To disable the trigger,
remove its three hook entries. The skill remains available manually.

### Manage instincts

Use the `mcp-cp` CLI to manage saved instincts:

```bash
mcp-cp list                          # List all instincts with confidence
mcp-cp show <id>                     # Detail view
mcp-cp approve <id>                  # Human approval (required for activation)
mcp-cp reject <id>                   # Deactivate an instinct
mcp-cp tune <id> --confidence 0.8    # Adjust confidence score
mcp-cp outcome <id> + "worked well"  # Record positive outcome
mcp-cp remove <id>                   # Delete an instinct
mcp-cp path                          # Print the resolved store directory
mcp-cp import <file> [--dry-run]     # Merge another instinct file into the store
```

## Optional: HTTP Transport

For remote deployment or multi-client scenarios, use the `--http` flag:

```json
{
  "command": "node",
  "args": ["dist/server/index.js", "--http"],
  "env": {
    "MCP_SERVER_PORT": "3100"
  }
}
```

The HTTP server exposes:

- `POST /mcp` — MCP protocol endpoint (Streamable HTTP)
- `GET /health` — Health check with engine status

It binds to `127.0.0.1`. To reach it from another machine, set both
`MCP_SERVER_HOST` (for example `0.0.0.0`) and `MCP_SERVER_API_KEY`; without a key
the server refuses to start on any address but loopback. Clients send
`Authorization: Bearer <key>`, and `/health` answers callers without the key with
status and version only. The server speaks plain HTTP, so put a TLS proxy in
front of it across an untrusted network.

## Optional: Memory Bridge

Connect to [mcp-memory-service](https://github.com/doobidoo/mcp-memory-service) to keep instincts and contexts across machines:

```json
{
  "env": {
    "MEMORY_BRIDGE_URL": "http://127.0.0.1:8000/api",
    "MEMORY_BRIDGE_API_KEY": "your-api-key"
  }
}
```

With the bridge configured:

- `sync_instincts` pushes the local instincts.
- `sync_contexts` pushes every loaded context, one memory per context. A context with `metadata.sync: false` is skipped, and contexts in subdirectories of `CONTEXTS_PATH` are never loaded and so never pushed.
- `restore_contexts` pulls contexts back and writes them into `CONTEXTS_PATH`. Existing files are left untouched and reported; `force: true` overwrites and keeps a `.bak`.

A context whose metadata is over the 9500-byte sync limit is refused at push time, with the size named in the error.

From mcp-memory-service 12.4.0 on, the service refuses to re-create content it has a delete on record for unless asked. The bridge sends `restore_deleted: true` with every store, so syncing unchanged content twice keeps one memory per item. Verified for contexts and instincts against 12.10.0.

!!! warning "Synced content leaves the machine"
    `sync_instincts` sends the rule text, trigger patterns and tags of every instinct to the configured service, and `sync_contexts` sends the full context files. Instincts distilled from work sessions can contain internal hostnames, customer names or infrastructure details. Only sync to a service you trust with that content.

If the service runs on HTTPS with a certificate from a private CA (mkcert, for example), set `NODE_EXTRA_CA_CERTS` to the CA file in the same `env` block.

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
| `MCP_CP_AUTO_REPAIR` | `1` | Write a repaired instinct file back to disk (a `.bak` is kept). Set to `0` to repair in memory only |

Both paths are optional overrides. Without `INSTINCTS_PATH` the store resolves to `./instincts` only inside an `mcp-context-provider` checkout, then `$XDG_DATA_HOME/mcp-context-provider/instincts`, then the default above. If you set them, use absolute paths.

## Migration from v1.x

v2.0 is a complete rewrite from Python to TypeScript. Key changes:

| v1.x (Python) | v2.x (TypeScript) |
|---------------|-------------------|
| `python context_provider_server.py` | `node dist/server/index.js` |
| `CONTEXT_CONFIG_DIR` | `CONTEXTS_PATH` |
| `AUTO_LOAD_CONTEXTS` | Always auto-loads |
| DXT packaging | MCPB bundle on the release page, or a build from source |
| 4 MCP tools | Context tools plus instinct lifecycle tools |
| No instincts | Instinct engine with confidence scoring |
| stdio only | stdio + HTTP transport |

Context JSON files (`contexts/*_context.json`) are compatible. The v2 Zod schema is stricter:

- `auto_corrections` values must be `{pattern, replacement}` objects (not plain strings)
- `session_initialization` requires `enabled` (boolean) and `actions` fields
- `metadata.priority` only accepts `high`, `medium`, `low` (not `critical`)
- `metadata.applies_to_tools` must have at least 1 element
