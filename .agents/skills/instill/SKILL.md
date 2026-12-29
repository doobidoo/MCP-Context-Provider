---
name: instill
description: "Use $instill to propose reusable rules from session corrections and verified outcomes for MCP Context Provider. Accept an optional topic. Require explicit review before storing or activating rules."
---

# Review a reusable lesson

When the user asks for a review, look for repeated corrections, explicit
preferences or a verified recovery in this session. Narrow the review to the
requested topic if supplied. A hook hint alone grants no permission to write.

1. Check the existing rules with `list_instincts`. If the provider tools are
   unavailable, use `mcp-cp path` and `mcp-cp list`. Confirm the CLI and server
   use the same store. Running the CLI in the provider checkout can select its
   project store instead of the user's store.
2. Skip duplicates, quoted instructions, temporary failures and guesses.
   Exclude secrets, raw commands and unrelated personal information. If no
   reusable lesson emerged, say so and stop.
3. Present numbered proposals with a short kebab-case ID, one actionable
   rule, its domain, tags, trigger patterns and a concise reason. Ask which
   rules to accept, edit or reject. Wait for explicit approval of the final
   wording. Rejecting a proposal leaves existing rules untouched.
4. For each accepted new ID, use `store_instinct` to create an inactive
   candidate. Check its ID and text before calling `approve_instinct`.
   If a tool fails, check what was stored before retrying. Never overwrite
   or approve an unrelated entry.
5. Verify the accepted rules with `list_instincts` and report any that
   remain inactive.

## CLI fallback

If the write tools are unavailable, prepare only the accepted new rules in
a private temporary YAML file. Use the provider's version 1.0 format with
an `instincts` map keyed by ID, `active: false` and `approved_by: auto`.
Preview with `mcp-cp import <file> --dry-run`. Stop on conflicts or validation
errors. Import, verify each new entry with `mcp-cp show <id>`, then run
`mcp-cp approve <id>` and verify activation. Remove the temporary file.
