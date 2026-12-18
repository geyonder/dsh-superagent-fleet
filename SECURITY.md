# Security Policy

## Supported Versions

Security fixes are applied to the latest minor release line:

| Version | Supported |
| --- | --- |
| `0.12.x` | Yes |
| `< 0.12.0` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub Issue for security vulnerabilities.

Instead, report vulnerabilities privately via [GitHub Security Advisories](https://github.com/geyonder/dsh-superagent-fleet/security/advisories/new) with:

- A description of the issue and affected component (`package/host/`, `package/client.js`, `skills/`, etc.)
- Steps to reproduce or a minimal proof-of-concept
- Potential impact

## Security Boundaries & Design Notes

- **Local-first storage**: Workspace memories (`.memory/`) and Fleet state live locally on your machine; Superagent Fleet never runs its own telemetry or external cloud sync.
- **Secret redaction**: Built-in redaction (`package/host/redaction.js`) scrubs common API keys, tokens, and credential patterns before writing summaries or recall snippets, and blocks `.env`/key-like files from being ingested automatically.
- **Explicit user confirmation**: Destructive operations (such as deleting source files or modifying repository files during workspace adoption) require explicit user confirmation.
