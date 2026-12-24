/**
 * The MCP server: tool list and tool handlers on top of the engine.
 *
 * A factory, not a module-level instance: an SDK server speaks to one
 * transport at a time, and tests need one without starting a process.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { Registry } from '../cli/registry.js';
import { CANONICAL_INSTINCTS_FILE } from '../config/paths.js';
import type { Engine } from '../engine/engine.js';

export interface McpServerDeps {
  engine: Engine;
  registry: Registry;
  /** Resolved instincts directory and the rule that produced it. */
  store: { path: string; source: string };
  version: string;
}

export function createMcpServer({ engine, registry, store, version }: McpServerDeps): Server {
  const server = new Server(
    { name: 'context-provider', version },
    { capabilities: { tools: {} } },
  );

  // -- List tools --------------------------------------------------------------

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'get_tool_context',
        description:
          'Get complete context (rules, syntax, preferences) for a specific tool',
        inputSchema: {
          type: 'object' as const,
          properties: {
            tool_name: {
              type: 'string',
              description: 'Tool name or category (e.g. "git", "dokuwiki", "terraform")',
            },
          },
          required: ['tool_name'],
        },
      },
      {
        name: 'get_syntax_rules',
        description: 'Get syntax-specific rules for a tool category',
        inputSchema: {
          type: 'object' as const,
          properties: {
            tool_name: {
              type: 'string',
              description: 'Tool name or category',
            },
          },
          required: ['tool_name'],
        },
      },
      {
        name: 'list_available_contexts',
        description: 'List all loaded context categories and their descriptions',
        inputSchema: {
          type: 'object' as const,
          properties: {},
        },
      },
      {
        name: 'apply_auto_corrections',
        description: 'Apply auto-correction patterns from matching contexts to text',
        inputSchema: {
          type: 'object' as const,
          properties: {
            text: { type: 'string', description: 'Text to apply corrections to' },
            tool_name: {
              type: 'string',
              description: 'Tool context to use for corrections',
            },
          },
          required: ['text', 'tool_name'],
        },
      },
      {
        name: 'build_injection',
        description:
          'Build a complete injection payload (contexts + instincts) for a tool/input combination',
        inputSchema: {
          type: 'object' as const,
          properties: {
            tool: { type: 'string', description: 'Tool name or pattern' },
            input: {
              type: 'string',
              description: 'Input text to match instincts against',
            },
          },
          required: ['tool', 'input'],
        },
      },
      {
        name: 'list_instincts',
        description:
          'List loaded instincts with filtering and pagination. Returns {total, matched, returned, offset, store, items} where store reports the resolved instincts directory and how it was resolved. Use include_rules=false for compact listings when many instincts are loaded (MCP client UIs may truncate large responses around 40-50KB).',
        inputSchema: {
          type: 'object' as const,
          properties: {
            domain: { type: 'string', description: 'Filter by domain (exact match)' },
            tag: { type: 'string', description: 'Filter by tag (membership in tags array)' },
            active_only: {
              type: 'boolean',
              description: 'Return only active instincts (default false)',
            },
            include_rules: {
              type: 'boolean',
              description:
                'Include rule text in items (default true). Set false for compact listing of large instinct sets.',
            },
            limit: {
              type: 'number',
              description: 'Maximum entries to return (default 1000, max 5000)',
            },
            offset: {
              type: 'number',
              description: 'Starting offset for pagination (default 0)',
            },
          },
        },
      },
      {
        name: 'store_instinct',
        description:
          'Store a new instinct candidate. Created as inactive with auto approval — use approve_instinct for human approval.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Unique kebab-case ID (e.g. "git-conventional-commits")' },
            rule: { type: 'string', description: 'The instinct rule text (20-80 tokens)' },
            domain: { type: 'string', description: 'Knowledge domain (e.g. "git", "typescript", "docker")' },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Tags for matching and categorization',
            },
            trigger_patterns: {
              type: 'array',
              items: { type: 'string' },
              description: 'Regex patterns that trigger this instinct',
            },
            confidence: { type: 'number', description: 'Initial confidence 0.0-1.0 (default 0.6)' },
          },
          required: ['id', 'rule', 'domain', 'tags', 'trigger_patterns'],
        },
      },
      {
        name: 'approve_instinct',
        description: 'Approve an instinct for active use (sets approved_by to human)',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Instinct ID to approve' },
          },
          required: ['id'],
        },
      },
      {
        name: 'reject_instinct',
        description: 'Reject/deactivate an instinct and lower its confidence',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Instinct ID to reject' },
          },
          required: ['id'],
        },
      },
      {
        name: 'record_outcome',
        description: 'Record a positive, negative, or neutral outcome for an instinct',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Instinct ID' },
            result: { type: 'string', enum: ['positive', 'negative', 'neutral'], description: 'Outcome result' },
            delta: { type: 'number', description: 'Confidence change (e.g. +0.05 or -0.1)' },
            note: { type: 'string', description: 'Optional note explaining the outcome' },
          },
          required: ['id', 'result', 'delta'],
        },
      },
      {
        name: 'sync_instincts',
        description: 'Push all local YAML instincts to mcp-memory-service. Requires memory bridge to be configured and connected.',
        inputSchema: { type: 'object' as const, properties: {} },
      },
      {
        name: 'sync_contexts',
        description:
          'Push all loaded contexts to mcp-memory-service. A context with metadata.sync false is skipped. Requires the memory bridge to be configured and connected.',
        inputSchema: { type: 'object' as const, properties: {} },
      },
      {
        name: 'restore_contexts',
        description:
          'Pull contexts from mcp-memory-service and write them into CONTEXTS_PATH. Existing files are left untouched unless force is true, which keeps a .bak of the previous file.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            force: {
              type: 'boolean',
              description: 'Overwrite existing context files, keeping a .bak (default false)',
            },
          },
        },
      },
    ],
  }));

  // -- Call tool ----------------------------------------------------------------

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    switch (name) {
      case 'get_tool_context': {
        const toolName = String(args?.['tool_name'] ?? '');
        if (!toolName) {
          return { content: [{ type: 'text', text: 'Error: tool_name is required' }] };
        }
        const matches = engine.matchContexts({ tool: toolName });
        if (matches.length === 0) {
          return {
            content: [{ type: 'text', text: `No context found for tool: ${toolName}` }],
          };
        }
        const merged = matches.map((m) => m.context);
        return { content: [{ type: 'text', text: JSON.stringify(merged, null, 2) }] };
      }

      case 'get_syntax_rules': {
        const toolName = String(args?.['tool_name'] ?? '');
        if (!toolName) {
          return { content: [{ type: 'text', text: 'Error: tool_name is required' }] };
        }
        const matches = engine.matchContexts({ tool: toolName });
        const rules: Record<string, unknown> = {};
        for (const m of matches) {
          if (m.context.syntax_rules) {
            rules[m.context.tool_category] = m.context.syntax_rules;
          }
        }
        return {
          content: [
            {
              type: 'text',
              text: Object.keys(rules).length
                ? JSON.stringify(rules, null, 2)
                : `No syntax rules found for tool: ${toolName}`,
            },
          ],
        };
      }

      case 'list_available_contexts': {
        const contexts = engine.getContexts();
        const list = Array.from(contexts.values()).map((c) => ({
          tool_category: c.tool_category,
          description: c.description,
          priority: c.metadata.priority ?? 'medium',
          applies_to: c.metadata.applies_to_tools,
        }));
        return { content: [{ type: 'text', text: JSON.stringify(list, null, 2) }] };
      }

      case 'apply_auto_corrections': {
        const text = String(args?.['text'] ?? '');
        const toolName = String(args?.['tool_name'] ?? '');
        if (!text || !toolName) {
          return {
            content: [{ type: 'text', text: 'Error: text and tool_name are required' }],
          };
        }
        const { text: result, applied } = engine.applyAutoCorrections(toolName, text);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                { corrected_text: result, corrections_applied: applied },
                null,
                2,
              ),
            },
          ],
        };
      }

      case 'build_injection': {
        const tool = String(args?.['tool'] ?? '*');
        const input = String(args?.['input'] ?? '');
        const loadError = await engine.refreshInstincts();
        if (loadError) console.error(`[mcp-cp] instinct store not reloaded: ${loadError}`);
        const payload = engine.buildInjection(tool, input);
        if (payload.instinct_rules.length > 0) {
          // A counter is not worth failing an injection for.
          await registry
            .recordUsage(payload.instinct_rules.map((r) => r.id))
            .catch((e) => console.error(`[mcp-cp] usage not recorded: ${e instanceof Error ? e.message : String(e)}`));
        }
        return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
      }

      case 'list_instincts': {
        const loadError = await engine.refreshInstincts();
        const all = engine.getAllInstincts();
        const total = all.length;

        const domainFilter = args?.['domain'] as string | undefined;
        const tagFilter = args?.['tag'] as string | undefined;
        const activeOnly = args?.['active_only'] === true;
        const includeRules = args?.['include_rules'] !== false; // default true
        const limitVal = Number(args?.['limit'] ?? 1000);
        const limit = Math.min(Math.max(Number.isNaN(limitVal) ? 1000 : limitVal, 1), 5000);
        const offsetVal = Number(args?.['offset'] ?? 0);
        const offset = Math.max(Number.isNaN(offsetVal) ? 0 : offsetVal, 0);

        const filtered = all.filter((i) => {
          if (domainFilter && i.domain !== domainFilter) return false;
          if (tagFilter && !(i.tags ?? []).includes(tagFilter)) return false;
          if (activeOnly && !i.active) return false;
          return true;
        });
        const matched = filtered.length;

        const page = filtered.slice(offset, offset + limit);
        const items = page.map((i) => {
          const base: Record<string, unknown> = {
            id: i.id,
            domain: i.domain,
            confidence: i.confidence,
            active: i.active,
            approved_by: i.approved_by,
            usage_count: i.usage_count,
          };
          if (includeRules) base['rule'] = i.rule;
          return base;
        });

        const response = {
          total,
          matched,
          returned: items.length,
          offset,
          store: { path: store.path, resolved_from: store.source },
          ...(loadError && { load_error: loadError }),
          items,
        };
        return { content: [{ type: 'text', text: JSON.stringify(response) }] };
      }

      case 'store_instinct': {
        const id = String(args?.['id'] ?? '');
        const rule = String(args?.['rule'] ?? '');
        const domain = String(args?.['domain'] ?? '');
        const tags = (args?.['tags'] as string[]) ?? [];
        const trigger_patterns = (args?.['trigger_patterns'] as string[]) ?? [];
        const confidence = Number(args?.['confidence'] ?? 0.6);

        if (!id || !rule || !domain) {
          return { content: [{ type: 'text', text: 'Error: id, rule, and domain are required' }] };
        }
        try {
          await registry.store({ id, rule, domain, tags, trigger_patterns, confidence });
          return {
            content: [{ type: 'text', text: JSON.stringify({ stored: id, file: CANONICAL_INSTINCTS_FILE, status: 'inactive — use approve_instinct to activate' }, null, 2) }],
          };
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }] };
        }
      }

      case 'approve_instinct': {
        const id = String(args?.['id'] ?? '');
        if (!id) return { content: [{ type: 'text', text: 'Error: id is required' }] };
        try {
          const instinct = await registry.approve(id);
          const dormant = instinct.confidence < instinct.min_confidence;
          return { content: [{ type: 'text', text: JSON.stringify({
            approved: id,
            confidence: instinct.confidence,
            active: instinct.active,
            ...(dormant && { warning: `not injected: confidence is below min_confidence ${instinct.min_confidence}. Raise it with a positive outcome or mcp-cp tune.` }),
          }, null, 2) }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }] };
        }
      }

      case 'reject_instinct': {
        const id = String(args?.['id'] ?? '');
        if (!id) return { content: [{ type: 'text', text: 'Error: id is required' }] };
        try {
          const instinct = await registry.reject(id);
          return { content: [{ type: 'text', text: JSON.stringify({ rejected: id, confidence: instinct.confidence, active: instinct.active }, null, 2) }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }] };
        }
      }

      case 'record_outcome': {
        const id = String(args?.['id'] ?? '');
        const result = String(args?.['result'] ?? '') as 'positive' | 'negative' | 'neutral';
        const delta = Number(args?.['delta'] ?? 0);
        const note = args?.['note'] ? String(args['note']) : undefined;
        if (!id || !result) return { content: [{ type: 'text', text: 'Error: id and result are required' }] };
        try {
          const instinct = await registry.recordOutcome(id, result, delta, note);
          return { content: [{ type: 'text', text: JSON.stringify({ id, result, new_confidence: instinct.confidence, outcomes: instinct.outcome_log.length }, null, 2) }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }] };
        }
      }

      case 'sync_instincts': {
        if (!engine.getMemoryBridge()) {
          return { content: [{ type: 'text', text: 'Error: MEMORY_BRIDGE_URL not configured' }] };
        }
        const connected = await engine.connectMemory();
        if (!connected) {
          return { content: [{ type: 'text', text: 'Error: memory bridge not reachable' }] };
        }
        let result;
        try {
          result = await engine.syncToMemory();
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }] };
        }
        if (!result) {
          return { content: [{ type: 'text', text: 'Error: sync failed (bridge not initialized)' }] };
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({
            pushed: result.pushed.length,
            orphaned: result.orphaned.length,
            errors: result.errors.length,
            memory_count: result.memoryCount,
            details: result,
          }, null, 2) }],
        };
      }

      case 'sync_contexts': {
        if (!engine.getMemoryBridge()) {
          return { content: [{ type: 'text', text: 'Error: MEMORY_BRIDGE_URL not configured' }] };
        }
        const connected = await engine.connectMemory();
        if (!connected) {
          return { content: [{ type: 'text', text: 'Error: memory bridge not reachable' }] };
        }
        const result = await engine.syncContextsToMemory();
        if (!result) {
          return { content: [{ type: 'text', text: 'Error: sync failed (bridge not initialized)' }] };
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({
            pushed: result.pushed.length,
            skipped: result.skipped.length,
            errors: result.errors.length,
            details: result,
          }) }],
        };
      }

      case 'restore_contexts': {
        if (!engine.getMemoryBridge()) {
          return { content: [{ type: 'text', text: 'Error: MEMORY_BRIDGE_URL not configured' }] };
        }
        const connected = await engine.connectMemory();
        if (!connected) {
          return { content: [{ type: 'text', text: 'Error: memory bridge not reachable' }] };
        }
        const force = args?.['force'] === true;
        try {
          // The pull now fails loudly on a bridge error or a runaway pager
          // rather than returning a partial set, so it can throw here.
          const result = await engine.pullContextsFromMemory({ force });
          if (!result) {
            return { content: [{ type: 'text', text: 'Error: pull failed (bridge not initialized)' }] };
          }
          return {
            content: [{ type: 'text', text: JSON.stringify({
              written: result.written.length,
              skipped: result.skipped.length,
              force,
              details: result,
            }) }],
          };
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }] };
        }
      }

      default:
        return { content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
    }
  });

  return server;
}
