# potetobuild

A verification harness and opt-in PR workflow kit for TypeScript, React, Next.js, and T3 Code.

- [Part 1: How It Works (Plain English)](#part-1-how-it-works-plain-english)
- [Part 2: How It Works (Technical Architecture)](#part-2-how-it-works-technical-architecture)
- [CLI Reference](#cli-reference)
- [Quickstart (Existing Repo)](#quickstart-existing-repo)
- [Self-Verification](#self-verification)

---

## Part 1: How It Works (Plain English)

### Why it exists

Coding agents can make a feature compile and pass unit tests while still leaving behind broken screens, modules wired in the wrong direction (such as client UI importing server secrets), `setTimeout` timing band-aids hidden behind soothing comments, or silent edits to risky files like database migrations, billing logic, and CI workflows.

Long rules pasted into system prompts tend to be forgotten as conversations grow. `potetobuild` moves those rules out of prose and into checks that actually run in the repository.

### The two halves

`potetobuild` splits agent safety into two parts:

1. **Repo guardrails (always deterministic, run locally and in CI)**
   - **Boundary rules (`.verify/boundaries.json`)**: state which folders may not import which other folders (for example, client components cannot import server-only modules).
   - **Code-quality lint (`potetobuild/eslint`)**: blocks raw timers (`setTimeout`, `setInterval`, etc.) in product code, bans excuse comments and unexplained lint/type suppressions, and flags disallowed cross-boundary imports in real time.
   - **Plain-English Feature Map (`.verify/feature-map.md`)**: lists the real user-facing flows, how a user reaches each one, and how runtime verification proves it works.
   - **Runtime proof harness (`.verify/runtime.mjs`)**: boots the real app or CLI, exercises it end to end (HTTP, subprocesses, browser checks), shuts down spawned processes cleanly, and saves a Proof Bundle (logs, screenshots, and JSON report) at `.verify/artifacts/latest/proof.md`.
   - **One-way-door PR check (`.verify/one-way-doors.yml` + `.github/workflows/potetobuild-ci.yml`)**: inspects pull request diffs for irreversible or high-blast-radius changes (auth, billing, schema migrations, lockfiles, CI configs) and blocks merge unless a human adds the `one-way-door-approved` label.

2. **Five opt-in workflow skills (`skills/`, `disable-model-invocation: true`)**
   - Because all five skills disable automatic model invocation, they cost zero prompt context on normal tasks and run only when you invoke them:
     - `pb-bootstrap`: sets up `.verify/`, ESLint config, PR template, CI workflow, `AGENTS.md` / `CLAUDE.md`, and an initial working runtime proof in a repository.
     - `pb-verify`: classifies whether changes touch a one-way door, runs all static checks, runs runtime verification, and validates `.verify/artifacts/latest/proof.md`.
     - `pb-grade`: sends the diff and Proof Bundle to a fresh reviewer agent from a different model family with zero builder conversation history so the builder does not grade its own work.
     - `pb-ratchet`: converts any human correction or escaped bug into a permanent boundary rule, lint rule, unit test, or runtime check proven red-to-green.
     - `pb-no-comments`: strips stale narration or excuse comments and fixes the shortcut they were hiding.

### How a typical change flows

1. **Set up once (`pb-bootstrap` / `potetobuild init`)**: adds `.verify/` configs, CI workflow, PR template, lean `AGENTS.md`, `CLAUDE.md`, and `eslint.potetobuild.mjs`.
2. **Write code with fast feedback**: while editing, `potetobuild/eslint` catches wrong-direction imports, raw timer hacks, and excuse comments immediately.
3. **Prove it works (`pb-verify`)**: runs `npm run verify:static` (typecheck, build, lint, repo structure check, boundary check, tests) and `npm run verify:runtime` to verify real user behavior and write `.verify/artifacts/latest/proof.md`.
4. **Independent review (`pb-grade`)**: dispatches a separate read-only reviewer on a clean context against the diff and Proof Bundle.
5. **Open PR and ratchet**: GitHub Actions checks lockfiles/CI changes and one-way-door rules evaluated from the base branch (`origin/${BASE_REF}`), blocks `HUMAN_REVIEW_REQUIRED` PRs without `one-way-door-approved`, and lets you lock any escaped mistake into permanent checks with `pb-ratchet`.

---

## Part 2: How It Works (Technical Architecture)

### Package layout and self-enforced layers

`potetobuild` enforces its own architecture in [`.verify/boundaries.json`](.verify/boundaries.json) via `potetobuild check-boundaries . --strict-unused`:

```text
  src/cli/index.ts        (bin: potetobuild)
         |
         v
  src/verify/index.ts     (package export: potetobuild/verify)
         |
         +--------------------+
         v                    |
  src/core/*.ts <-------------+--- src/eslint/ (package export: potetobuild/eslint)
  (pure analysis & config;         root export "." re-exports src/core/* via src/index.ts)
   no imports from cli/verify/eslint)
```

- **Isolation rules**: `core-isolation` (`src/core/**` cannot import `src/cli/**`, `src/verify/**`, or `src/eslint/**`), `eslint-isolation` (`src/eslint/**` may import `src/core/**` only), and `verify-isolation` (`src/verify/**` cannot import `src/cli/**`).
- **Package exports** (`package.json`):
  - `"."` -> `./dist/index.js` (`src/core/*`)
  - `"./eslint"` -> `./dist/eslint/index.js`
  - `"./verify"` -> `./dist/verify/index.js`
  - bin `"potetobuild"` -> `./dist/cli/index.js`

### Subsystems

#### 1. Directional Module Boundaries (`src/core/boundaries.ts`, `src/core/glob.ts`)
- **AST import extraction & directives**: parses TypeScript/JS files with the TypeScript compiler API (`extractImports`) to collect static `import`/`export ... from`, dynamic `import()`, and `require()` calls along with `isTypeOnly` flags, plus `detectFileDirective` for top-of-file `"use client"` / `"use server"` directives so rules can scope via `fromDirective` and `allowTypeOnly`.
- **`tsconfig` resolution**: `findNearestTsconfig` walks upward from each source file inside `rootDir`. `loadTsconfigPathAliasesWithFiles` and `loadTsconfigPathAliasesForFile` resolve `compilerOptions.baseUrl` and `compilerOptions.paths` across `extends` chains and a config's own `references` (without inheriting `references` through `extends`), and record existing plus unresolved candidate paths within `rootDir` so cache invalidators detect newly created or deleted configs.
- **Next.js App Router glob support**: `compileGlobMatcher` (using `picomatch`) and `escapeNextRouteSegments` / `escapeUnambiguousNextSegments` treat Next.js route-group and param segments like `(auth)`, `[id]`, `[...slug]`, `[[...catchall]]`, and intercepting routes (`(.)photo`) as literals without breaking standard character classes or extglobs.
- **Strict dead-rule & disallow auditing (`--strict-unused`)**: `checkBoundariesWithReport` tracks per-rule matched source files and workspace disallow pattern hits. `isWorkspaceDisallowGlob` uses `readTopLevelWorkspaceEntries` (and path prefixes `./`, `../`, `/`, `**`, `@/`, or wildcards in the first segment) to warn on unmatched workspace patterns (such as `src/missing-server/**` or `@/server/**`) while ignoring `node:*`, external packages (`stripe/*`, `next/**`, `chart.js`), and `@scope/*` npm packages.

#### 2. ESLint 9 Flat Config Plugin (`potetobuild/eslint`, `src/eslint/`)
- `createPotetoBuildConfig(options)` returns a flat-config array whose `ignores` apply strictly to the `"potetobuild/rules"` block so downstream lint rules keep running on ignored files.
- **Rules**:
  - `potetobuild/no-cross-boundary-imports`: runs boundary checks inside ESLint using `loadAliasesForFileCached`, validating `exists`, `mtimeNs`, and `size` across all tracked existing and unresolved `tsconfig` files.
  - `potetobuild/no-footguns`: bans raw `setTimeout`, `setInterval`, `requestAnimationFrame`, and `requestIdleCallback` (bare or via `globalThis`/`window`/`self`/`global`) when `banTimers: true` (default), plus optional `banUseEffect: true`, with file-glob escape hatches `allowTimersInFiles` and `allowUseEffectInFiles`.
  - `potetobuild/no-excuse-comments`: bans workaround/rationalization comments (`ALWAYS_EXCUSE_RE` and non-JSDoc `NON_JSDOC_EXCUSE_RE`) and unjustified `eslint-disable*`, `@ts-ignore`, `@ts-nocheck`, and `@ts-expect-error` directives (`strict: true` limits comments to JSDoc or `@constraint:`; `requireConstraintTag: true` requires `@constraint:` on suppressions). Bare all-rule or self-targeting ESLint suppressions that disable in-process reporting are caught out-of-band by `findUnjustifiedSuppressions` (`src/core/comments.ts`).

#### 3. Repository Structure Gate (`src/core/repo-check.ts`)
- `checkRepoStructure(rootDir)` verifies:
  - `AGENTS.md` exists, is non-empty, and stays `<= 120` lines.
  - `.verify/feature-map.md` parses cleanly with at least one feature having `**Reach:**` and `**Proof:**` entries and no `<fill ...>` placeholder tokens.
  - `.verify/one-way-doors.yml` parses cleanly via `parseOneWayDoorsConfig`.
  - `.verify/boundaries.json` (when present) parses cleanly and its included source files contain zero out-of-band self-suppressing comment directives.
  - Any `skills/*/SKILL.md` directories pass frontmatter validation (`name`, `description`, `disable-model-invocation: true`).
  - `package.json` (when present) defines both `verify:static` and `verify:runtime`.

#### 4. Runtime Verification & Proof Bundles (`potetobuild/verify`, `src/verify/index.ts`, `src/core/proof.ts`)
- **Process lifecycle helpers**:
  - `startManagedProcess`: spawns commands in a detached process group on POSIX, streams stdout/stderr to a log file, merges `options.env` onto `process.env` (deleting keys set to `undefined`), and supports `inheritEnv: false` for a clean `{}` environment.
  - `stopManagedProcess`: sends `SIGTERM` to the full process group, waits `graceMs`, and escalates to `SIGKILL` if still alive.
  - `waitForHttpReady` and `waitForLogPattern`: poll readiness with timeouts.
- **Proof Bundles**:
  - `createProofRun(baseArtifactsDir, repoName, runLabel)` creates a timestamped run directory under `.verify/artifacts/<timestamp>/`, records `saveArtifact(...)` entries and checks with `CheckStatus` (`"PASS" | "FAIL" | "SKIPPED"`), writes `proof.json` and `proof.md` (`renderProofMarkdown`), validates everything with `validateProofBundle`, and updates `.verify/artifacts/latest/`.
  - `SKIPPED` checks require a non-empty `details` reason, and `overallStatus` automatically evaluates to `"FAIL"` if any check failed or every check was `SKIPPED` (`0` passing checks). `validateProofBundle` also enforces `isSubpath` artifact containment and non-empty artifact files.

#### 5. One-Way-Door PR Classifier & CI Workflow (`src/core/doors.ts`, `templates/github/potetobuild-ci.yml`)
- `evaluateOneWayDoors` inspects changed files (and unified diffs when rules define `contentPatterns`) and returns `TWO_WAY_DOOR` (exit `0`), `HUMAN_REVIEW_REQUIRED` (exit `2`, matched by `path` or `unverified-content` when diff text is unavailable), or error (exit `1`).
- `templates/github/potetobuild-ci.yml` protects against self-bypassing PRs in two stages:
  1. Before `npm ci` runs install scripts, diffs `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `.npmrc`, and `.github/workflows/potetobuild-ci.yml` against `origin/${BASE_REF}...HEAD` and blocks without the `one-way-door-approved` label.
  2. Extracts `origin/${BASE_REF}:.verify/one-way-doors.yml` (falling back to `.verify/one-way-doors.yml` if newly added), runs `check-doors --base origin/${BASE_REF}`, blocks `HUMAN_REVIEW_REQUIRED` (exit `2`) without `one-way-door-approved`, and then runs `npm run verify:static`.

#### 6. Skill Installer (`src/core/skills.ts`)
- `installSkills` validates each `skills/<name>/SKILL.md` and creates (or dry-runs / uninstalls) symlinks under `--target` targets: `~/.claude/skills` (`claude`), `~/.gemini/config/skills` (`antigravity`), `~/.cursor/skills` (`cursor`), or `all`.

---

## CLI Reference

```text
potetobuild init [dir] [--stack nextjs|node|generic] [--dry-run] [--force] [--json]
potetobuild check-doors [--base <ref>] [--files <csv>] [--config <path>] [--cwd <dir>] [--json]
potetobuild check-boundaries [dir] [--config <path>] [--strict-unused] [--json]
potetobuild check-repo [dir] [--json]
potetobuild proof-summary --run-dir <dir> [--json]
potetobuild install-skills [--target claude|antigravity|cursor|all] [--home <dir>] [--dry-run] [--uninstall] [--json]
```

Exit codes for `check-doors`: `0` = `TWO_WAY_DOOR`, `2` = `HUMAN_REVIEW_REQUIRED`, `1` = error.

---

## Quickstart (Existing Repo)

1. Install `potetobuild` as a local or git `devDependency` so CLI commands, CI, and `potetobuild/eslint` resolve in clean environments:

```bash
npm install -D github:0xTropics/potetobuild
```

2. Preview and scaffold `.verify/`, `AGENTS.md`, `CLAUDE.md`, PR template, CI workflow, `.gitignore` entry, and `package.json` scripts (`--stack nextjs`, `node`, or `generic`):

```bash
npx potetobuild init . --stack nextjs --dry-run
npx potetobuild init . --stack nextjs
```

Note: Starter `.verify/feature-map.md`, `.verify/boundaries.json`, and `.verify/runtime.mjs` files are intentionally strict unconfigured templates — tailor them to your repository before running `check-boundaries --strict-unused`, `check-repo`, or `verify:runtime`.

3. Preview and symlink the opt-in T3 Code skills across supported harnesses:

```bash
npx potetobuild install-skills --target all --dry-run
npx potetobuild install-skills --target all
```

---

## Self-Verification

`potetobuild` verifies itself with its own static and runtime gates:

```bash
npm run verify
```

This runs `verify:static` (`typecheck`, `build`, `lint`, `check:repo`, `check:boundaries` with `--strict-unused`, `vitest run`) followed by [`scripts/verify-runtime.mjs`](scripts/verify-runtime.mjs), which scaffolds a temporary Next.js-style fixture app and executes 7 red-to-green mutation proofs (including headless Chromium checks) and writes a Proof Bundle to `.verify/artifacts/latest/proof.md` (`.verify/artifacts/` is gitignored).
