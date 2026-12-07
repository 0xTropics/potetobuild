# potetobuild

A lean verification environment and opt-in PR workflow kit built for TypeScript, React, Next.js, and T3 Code.

Instead of always-on prompt hooks that bloat context and slow down simple tasks, `potetobuild` splits agent engineering into two parts:

1. **Per-repo deterministic environment (Layers 1-3):**
   - Directional module boundaries (`.verify/boundaries.json` + ESLint rule)
   - Footgun & rationalization-comment lint (`potetobuild/eslint`)
   - Canonical static gate (`npm run verify:static`)
   - User-perspective Feature Map (`.verify/feature-map.md`) + runnable verification harness (`npm run verify:runtime`)
   - One-way-door PR classifier (`.verify/one-way-doors.yml` + GitHub Actions workflow)
2. **Five opt-in T3 Code skills (`skills/` — zero always-on hooks):**
   - `pb-bootstrap`: one-time repo setup and end-to-end verification check
   - `pb-verify`: classify doors + run static & runtime checks + validate Proof Bundle
   - `pb-grade`: dispatch a fresh cross-model `delegate_task` reviewer with zero builder history
   - `pb-ratchet`: turn a correction or escaped bug into a permanent red-to-green check
   - `pb-no-comments`: strip workaround/stale comments and fix masked shortcuts

## Quickstart (Existing Next.js / TypeScript Repo)

```bash
# 1. Build potetobuild locally
npm install && npm run build

# 2. Scaffold into a target repo (add --dry-run to preview first)
node <path-to-potetobuild>/dist/cli/index.js init /path/to/repo --stack nextjs

# 3. Preview skill installation across Claude, Antigravity, and Cursor
node <path-to-potetobuild>/dist/cli/index.js install-skills --target all --dry-run

# 4. Install symlinks when ready
node <path-to-potetobuild>/dist/cli/index.js install-skills --target all
```

## Self-Verification

`potetobuild` verifies itself with its own process:

```bash
npm run verify
```

This runs static checks (`typecheck`, `build`, `lint`, `check:repo`, `check:boundaries`, `vitest`) followed by `scripts/verify-runtime.mjs`, which scaffolds a temporary Next.js-style fixture app and executes 7 red-to-green mutation proofs including real headless Chromium checks and a persisted Proof Bundle at `.verify/artifacts/latest/proof.md`.

Note: `.verify/artifacts/` is gitignored so binary screenshots and server logs do not bloat git history. Paste `proof.md` into your PR description and attach key screenshots or upload `.verify/artifacts/` as a CI workflow artifact.

Harness details:
- `createPotetoBuildConfig({ ignores })` applies `ignores` only to the `"potetobuild/rules"` flat-config block so downstream lint rules keep running on ignored files.
- `potetobuild check-boundaries --strict-unused` fails when any rule matches 0 files or any workspace disallow pattern (under an existing top-level workspace entry, relative path, `@/`, or leading wildcard) matches 0 files (`node:*`, external packages, and `@scope/*` remain allowed).
- `CheckStatus` supports `"SKIPPED"` alongside `"PASS"` and `"FAIL"` (`overallStatus` still fails if any check fails or every check was skipped).
- `startManagedProcess` merges `options.env` onto `process.env` by default (`undefined` keys removed) and supports `inheritEnv: false` for a clean isolated environment.

CI setup note: `.github/workflows/potetobuild-ci.yml` assumes `potetobuild` is installed as a git/local `devDependency` in the target repo (so `potetobuild` and `potetobuild/eslint` resolve in CI), and PRs flagged as `HUMAN_REVIEW_REQUIRED` stay blocked until a human adds the `one-way-door-approved` label.
