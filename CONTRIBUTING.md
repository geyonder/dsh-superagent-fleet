# Contributing to Superagent Fleet

Thank you for your interest in contributing to **Superagent Fleet**!

## Repository Layout

- `package/` — The DSH plugin (`dsh-superagent-fleet`), containing host services (`package/host/`), single-file web UI (`package/client.js`), i18n dictionaries (`package/locale/{zh,en}.json`), and unit/integration tests (`package/test/`).
- `docs/` — Public user guides (`docs/guides/`), API/developer reference (`docs/guides/reference.md`), and visual assets (`docs/assets/`).
- `skills/` — Standalone cross-tool `.memory/` skill and hook installer (`skills/superagent-fleet-memory/`).
- `spikes/` — Static contract checks, host smoke tests, and DSH host API probes.

## Key Engineering Invariants

1. **Zero runtime dependencies in `package/`**: Do not add third-party `dependencies` to `package/package.json`. Rely on Node.js 24 built-ins and DSH host APIs.
2. **Single-file, build-free `package/client.js`**: `package/client.js` runs directly in DSH Web without a bundler. Keep it self-contained using React `createElement` (no JSX).
3. **3-way i18n key parity**: Any UI copy key added or changed in `package/client.js` must stay synchronized across `package/locale/zh.json` and `package/locale/en.json`.

## Local Verification

Requires **Node.js 24.x**.

```bash
# 1. Run all plugin unit and integration tests
cd package && npm test

# 2. Run bundle static contract and host smoke checks
node spikes/bundle/static-check.mjs
node spikes/bundle/host-smoke.mjs

# 3. Dry-run the standalone .memory/ skill installer
node skills/superagent-fleet-memory/install.mjs --dry-run
```

> Note on Node 24: Always run `npm test` inside `package/` (do not pass bare directory names directly to `node --test`).

## Submitting Changes

1. Fork the repository and create a branch from `main`.
2. Keep pull requests focused on a single bug fix, documentation improvement, or feature.
3. Ensure all verification commands above pass before opening a PR.
4. Update `docs/` (and both `README.md` / `README_EN.md` if user-facing behavior changes).
