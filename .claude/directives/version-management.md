# Version Management Directive

## Version Sources (Two-File Sync)

Version MUST be consistent across exactly two files:

1. **`package.json`** — `"version"` field (authoritative source)
2. **`VERSION`** — plain text file, single line, no trailing newline

Both files must always match. The release manager agent handles this automatically.

## Semantic Versioning

This project follows [Semantic Versioning 2.0.0](https://semver.org/):

- **MAJOR** — breaking changes to MCP tool API or context/instinct file format
- **MINOR** — new MCP tools, new engine features, new CLI commands
- **PATCH** — bug fixes, documentation, internal refactors

### Pre-Release Phase

Current phase: **beta** (v2.0.0-beta.x)

Progression: `alpha` → `beta` → `rc` → `stable`

- **alpha**: API may change, features incomplete, not for production
- **beta**: Feature-complete, API stabilizing, may have known issues
- **rc**: Release candidate, only critical fixes before stable
- **stable**: Production-ready (drop pre-release suffix)

## CHANGELOG Format

Follow [Keep a Changelog](https://keepachangelog.com/en/1.0.0/):

- `[Unreleased]` section always at top for accumulating changes
- Sections: Added, Changed, Fixed, Removed (only include non-empty sections)
- Date format: YYYY-MM-DD
- Most recent release first

## Release Process

- Releases are cut from the **main branch** (no long-lived release branches; the short `release/vX.Y.Z` branch only carries the release commit into its pull request)
- Tag format: `vX.Y.Z` or `vX.Y.Z-pre.N` (e.g., `v2.0.0-alpha.4`)
- **Always use the Release Manager agent** (`.claude/agents/github-release-manager.md`)
- Never bump versions manually — the agent ensures consistency
- The release commit goes through a pull request; the tag is set on the merged commit on `main`
- Pushing the `vX.Y.Z` tag runs `.github/workflows/release.yml`, which creates the GitHub release

## MCP Registry

`server.json` is the entry for [registry.modelcontextprotocol.io](https://registry.modelcontextprotocol.io).
Neither it nor `mcpb/manifest.json` is a version file: `release.yml` fills in the
version, and for `server.json` the bundle's URL and hash. Do not bump them.

The job `publish-mcp-registry` runs after the GitHub release exists and logs in with
the workflow's OIDC token. A version can be published only once and not changed
afterwards. If the job is red, the release itself is fine; repeat only that part with
`gh run rerun <run-id> --failed`.

## Version Bump Decision Matrix

| Change | Bump |
|--------|------|
| New MCP tool | MINOR |
| New CLI command | MINOR |
| New engine capability | MINOR |
| Bug fix | PATCH |
| Context/instinct file format change | MAJOR |
| MCP tool API change (params/response) | MAJOR |
| Documentation only | PATCH |
| Dependency update | PATCH |
| Pre-release increment | PRE (e.g., alpha.3 → alpha.4) |
