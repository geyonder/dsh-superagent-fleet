# Security Policy

## Supported Versions

Security fixes are applied to the latest minor release line:

| Version | Supported |
| --- | --- |
| `0.16.x` (DSH `0.4.0+`) | Yes |
| `0.15.1` (DSH `0.3.0` pinned line) | Security fixes only (as needed) |
| `< 0.15.1` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub Issue for security vulnerabilities.

Instead, report vulnerabilities privately via [GitHub Security Advisories](https://github.com/geyonder/dsh-superagent-fleet/security/advisories/new) with:

- A description of the issue and affected component (`package/host/`, `package/client.js`, `skills/`, etc.)
- Steps to reproduce or a minimal proof-of-concept
- Potential impact

## Security Boundaries & Design Notes

- **Local-first storage**: Workspace memories (`.memory/`) and Fleet state live locally on your machine; Superagent Fleet never runs its own telemetry or external cloud sync.
- **Secret redaction & safe Git sync**: Built-in redaction (`package/host/redaction.js`) scrubs common API keys, tokens, and credential patterns before writing summaries or recall snippets, and blocks `.env`/key-like files from being ingested automatically. Optional Git memory sync is off by default; when enabled, it runs secret scanning before every commit/push, excludes `episodes/` from public-repo pushes, aborts immediately on rebase conflicts, and never force-pushes.
- **Monotonic readonly guards for unattended background tasks**: Read-only cross-project delegation (`fleet_delegate_readonly`), background inbox prep, and internal advisor sessions are enforced behind DSH's monotonic `ctx.tools.guard` allowlist + sensitive-path blocker and durable `sandbox/mode: 'read-only'` (fail-closed when the guard is unavailable).
- **Explicit user confirmation**: High-impact or irreversible operations (modifying core personal principles, hard-forgetting/deleting memory, initializing `.memory/` in an uninitialized directory, deleting source files, or force-overriding secret warnings) require explicit user confirmation.
