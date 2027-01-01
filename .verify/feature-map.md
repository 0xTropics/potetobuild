# potetobuild Feature Map

## Feature: Scaffold Repo Environment (`init`)
- **Reach:** Run `node dist/cli/index.js init <dir> --stack nextjs`
- **Proof:** Creates `.verify/` starters, CI template matching the default branch, `AGENTS.md`, and `CLAUDE.md`; `check-repo` fails until starter feature-map placeholders are replaced and exits 0 once real features are documented.

## Feature: Directional Module Boundary Gate (`check-boundaries` and ESLint plugin)
- **Reach:** Run `node dist/cli/index.js check-boundaries <dir>` or `npx eslint` with `potetobuild/eslint`
- **Proof:** Exits non-zero with `file:line` and actionable root-cause message on cross-boundary imports (including `import type`), raw timers, or excuse comments; exits 0 after fixing at root cause.

## Feature: One-Way Door Classifier (`check-doors`)
- **Reach:** Run `node dist/cli/index.js check-doors --files <csv>` or `--base <ref>`
- **Proof:** Exits 0 (`TWO_WAY_DOOR`) on safe reversible files and exits 2 (`HUMAN_REVIEW_REQUIRED`) when migration, destructive SQL, billing, or CI paths match `.verify/one-way-doors.yml`.

## Feature: Repo Structure Validator (`check-repo`)
- **Reach:** Run `node dist/cli/index.js check-repo <dir>`
- **Proof:** Enforces `AGENTS.md <= 120` lines, valid `.verify/feature-map.md` without placeholders, valid `.verify/one-way-doors.yml`, valid opt-in skills (`disable-model-invocation: true`, zero hooks), and `verify:static` / `verify:runtime` scripts.

## Feature: Runtime Harness and Proof Bundle (`verify:runtime` and `proof-summary`)
- **Reach:** Run `npm run verify:runtime` followed by `node dist/cli/index.js proof-summary --run-dir .verify/artifacts/latest`
- **Proof:** Executes 12 red-to-green proofs against a live fixture HTTP app in headless Chromium and isolated temp git repos, tears down spawned processes, and writes non-empty `proof.json`, `proof.md`, and PNG screenshots in `.verify/artifacts/latest/`.

## Feature: Initialize Fresh Repo Baseline (`init-repo`)
- **Reach:** Run `node dist/cli/index.js init-repo <dir> [--no-github] [--dry-run] [--json]`
- **Proof:** Merges `.gitignore` defaults without duplicating entries, writes starter `AGENTS.md` (<= 50 lines) and `CLAUDE.md` without clobbering existing files unless `--force`, initializes `main` with a clean baseline commit (no `Co-Authored-By`), and creates/pushes the private GitHub repo plus `one-way-door-approved` label unless `--no-github`.

## Feature: Opt-In T3 Skill Installer (`install-skills`)
- **Reach:** Run `node dist/cli/index.js install-skills --target all --home <dir>` and `--uninstall`
- **Proof:** Creates valid symlinks for all 10 skills (`pb-bootstrap`, `pb-execute`, `pb-fix`, `pb-grade`, `pb-guide`, `pb-init`, `pb-no-comments`, `pb-ratchet`, `pb-upgrade`, `pb-verify`) in `.claude/skills`, `.gemini/config/skills`, and `.cursor/skills` (30 symlinks with `--target all`) without touching unrelated skills, and cleanly removes only its own symlinks on `--uninstall`.

## Feature: Workflow Stage Report (`status`)
- **Reach:** Run `node dist/cli/index.js status <dir>` (optionally `--base <ref>` or `--json`)
- **Proof:** Reports exactly one stage (`empty-repo`, `spec-only`, `needs-bootstrap`, `ready-for-task`, `needs-verify`, `needs-grade`, `ready-for-pr`, `merged-cleanup`) with observed signals, one next step, and stay-or-fresh-thread advice; falls back to `needs-verify` when the work tree no longer matches the fingerprint recorded in the proof, keeps a passing proof filtered with `--flow` (`filteredFlows`) at `needs-verify` with proof state `partial`, ignores a grade older than the proof, reports `merged-cleanup` only when the branch's work is in the base, warns that `one-way-door-approved` is required when changed files are `HUMAN_REVIEW_REQUIRED`, and reports upgrade gaps in `facts.upgrade` with an `upgradeWarning` that recommends `pb-upgrade` while keeping the stage unchanged.

## Feature: Runtime Production-Isolation Guard (`assertSafeRuntimeEnv`)
- **Reach:** Import `assertSafeRuntimeEnv` (or `checkRuntimeEnv`) from `potetobuild/verify` and call it at the top of `.verify/runtime.mjs`
- **Proof:** Throws on a live payment key (`sk_live_...`) or a non-local database/hosted-backend URL (for example `*.supabase.co`), naming each variable and reason without echoing the value or credentials; does not throw for a local socket database URL and an `sk_test_` key.

## Feature: Flow-Filtered Runtime Runs (`parseRuntimeArgs`, `selectRuntimeFlows`)
- **Reach:** Run `npm run verify:runtime -- --flow <id>[,<id>]` (or `--list-flows`) in a repo whose `.verify/runtime.mjs` uses `parseRuntimeArgs` and `selectRuntimeFlows`
- **Proof:** A filtered run writes `filteredFlows` into `proof.json`, renders a `PARTIAL RUN` verdict in `proof.md`, and `status` stays at `needs-verify` (proof state `partial`); an unfiltered run on the same work tree moves `status` to `needs-grade` (proof state `passing`).

## Feature: Upgrade Gap Detection (`status` `facts.upgrade`)
- **Reach:** Run `node dist/cli/index.js status <dir> --json` in a bootstrapped repo pinned to an older potetobuild
- **Proof:** A repo pinned to `#v0.2.0` whose `.verify/runtime.mjs` lacks `assertSafeRuntimeEnv` and `--flow` support reports `facts.upgrade.needsUpgrade: true` with `potetobuild-version`, `runtime-env-guard`, and `runtime-flow-filter` gaps and a non-null `upgradeWarning`, at the same stage (`ready-for-task`); after bumping to `#v0.5.1` and wiring `assertSafeRuntimeEnv`, `parseRuntimeArgs`, and `selectRuntimeFlows`, it reports `needsUpgrade: false`, `gaps: []`, and `upgradeWarning: null`.
