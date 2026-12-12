# potetobuild

A practical toolkit that puts the core ideas from Lauren Tan's (`poteto`'s) talk [*"All Code Is Slop (Except Mine)"*](https://www.youtube.com/watch?v=O_zcc6Xl12g) into any TypeScript, React, or Next.js codebase — designed so you can trust what AI agents build even if you don't read every line of code yourself.

- [Part 1: Plain-English Guide (For Builders)](#part-1-plain-english-guide-for-builders)
- [Getting Started (Let Your Agent Do the Setup)](#getting-started-let-your-agent-do-the-setup)
- [What It Covers Today (and What It Doesn't Yet)](#what-it-covers-today-and-what-it-doesnt-yet)
- [Part 2: Technical Architecture](#part-2-technical-architecture)
- [CLI Reference](#cli-reference)
- [Self-Verification](#self-verification)

---

## Part 1: Plain-English Guide (For Builders)

### The core idea (from poteto's talk)

AI coding agents can make code finish building and pass quick checks while still breaking real pages, wiring server secrets into browser code, adding quick-fix patches instead of solving bugs, or changing sensitive files like billing or logins without asking.

Writing longer and longer instructions into prompt files doesn't reliably stop this — agents forget long prose rules or write comments explaining why they skipped them. In *"All Code Is Slop (Except Mine)"*, poteto argues that reliability comes from investing in the **project's environment**, not from reviewing more AI code line by line:

1. **Treat your codebase like a garden:** Agents copy whatever already sits in your project. If one agent leaves a sloppy shortcut ("weed"), the next agent copies it until shortcuts spread everywhere. Keep the project clean and block bad patterns at the door.
2. **Build an Inverted Trust Pyramid:** Put most of your trust in automatic guardrails built into the project itself, and keep written prose instructions short and reserved for judgment calls:

```text
  \   4. Short On-Demand Instructions   /  <- Short AGENTS.md + opt-in skills
   \   3. Real-World Behavior Proof    /   <- App actually runs; Proof Bundle saved
    \   2. Automatic Checks & Rules   /    <- Boundaries, footgun & comment checks, tests
     \   1. Clean Project Layout     /     <- Separate browser vs server folders
```

3. **Review proof instead of reading raw code:** Instead of trying to audit hundreds of lines of unfamiliar code, check three simple questions: Did the automatic guardrails pass? Does the Proof Bundle show the real app doing what the feature map promises? Did the change touch anything hard to undo?
4. **Lock every fix in place:** Never just tell an agent "don't do that again" in chat — turn every correction into a permanent rule or automated check so the mistake cannot silently return later.

### What `potetobuild` puts in your project

When set up in a repository, `potetobuild` adds concrete guardrails that run automatically on every check:

- **Strict separation between folders (`.verify/boundaries.json`):** Stops an agent from accidentally pulling server-only keys, database code, or internal helpers into browser pages (and vice versa).
- **Automatic code hygiene (`potetobuild/eslint` & optional `knip`):** Blocks fragile timing workarounds in product code, rejects excuse or stale filler comments, stops agents from muting warnings without an explicit constraint reason, and catches unused files or leftover code before agents copy them.
- **Plain-English feature map (`.verify/feature-map.md`):** Lists what your app actually does from a user's point of view — how someone clicks to each feature and what must happen for it to count as working — so both you and your AI share clear names instead of guessing.
- **Human-first Visual Proof Bundle (`.verify/runtime.mjs` -> `.verify/artifacts/latest/proof.md`):** Starts your app or tool, exercises real user flows (such as clicking through pages in a real browser or running commands), shuts everything down cleanly, and writes a saved summary (`proof.md`) that opens with a plain-English merge verdict, flagged high-impact areas, inline screenshots, and an optional user-flow diagram.
- **Never test against production (`assertSafeRuntimeEnv`):** The proof runner refuses to start if your environment holds a live payment key (such as `sk_live_...`) or a database or backend URL that points at a hosted service instead of your machine. The error names the variable but never prints its value.
- **Quick single-flow runs that don't count as done (`--flow`):** While building, your agent can re-run just one flow (`npm run verify:runtime -- --flow checkout`). That proof is marked `PARTIAL RUN`, and the repo is not treated as verified until a full run passes.
- **"Stop and ask me" safety pauses (`.verify/one-way-doors.yml` + GitHub workflow):** Watches for changes that are risky or hard to reverse — authentication, payments/billing, database changes, package lockfiles, or deploy workflows — and blocks merging on GitHub until a human explicitly adds the `one-way-door-approved` label.

### The 9 on-demand agent commands

Instead of forcing heavy background prompts onto every small edit, `potetobuild` provides nine opt-in skills (`skills/`). They stay completely out of the way until you ask your agent to run one:

| Command | When you use it | What your agent does for you |
| --- | --- | --- |
| `pb-bootstrap` | Once when setting up a repo | Reads your project, sets up boundaries/doors/CI, writes a real plain-English feature map and proof runner, and checks everything passes |
| `pb-verify` | Right after finishing a feature or fix | Checks whether risky files were touched, runs all static checks, runs the live app proof, and verifies `proof.md` |
| `pb-grade` | Before merging an important change | Sends the diff and Proof Bundle to a fresh reviewer model with zero memory of building it, so an agent never grades its own work |
| `pb-ratchet` | Whenever you catch a bug or mistake | Turns your feedback into a permanent rule or check, proves the new check catches the bug, and sweeps matching shortcuts out of the codebase |
| `pb-no-comments` | To tidy up after fast iteration | Removes stale narration or excuse comments and fixes any shortcuts those comments were hiding |
| `pb-guide` | Whenever you are unsure what to do next | Runs `potetobuild status`, explains in plain English where the repo stands, names the one next step, says whether to stay in this thread or open a fresh one, and drafts the prompt for that next thread |
| `pb-execute` | To build a new project from a written spec (greenfield) | Asks all its questions upfront, splits the spec into small ordered PRs, builds each one in its own worktree with tests, a full `pb-verify`, and `pb-grade`, and stops only for your decisions, risky-file approvals, and merges |
| `pb-fix` | To fix bugs or work through a task list on an existing project (brownfield) | Splits bug reports, screenshots, or task lists into items, reproduces each bug with a failing test first, fixes it at the root, locks it in with `pb-ratchet`, verifies and grades it, and gives you one summary table of PRs to approve |
| `pb-upgrade` | When `potetobuild status` or `pb-fix` says the repo's potetobuild setup is out of date | Bumps `potetobuild` on its own branch, patches only the reported gaps (env guard, `--flow` support, Next.js `typegen`, CI guard) without overwriting your custom rules or flows, runs a full `pb-verify` and `pb-grade`, and opens one standalone PR for you to approve |

Every skill except `pb-guide` ends with a short "What's next" note pointing at the following step, so you are never left guessing after a command finishes. `pb-execute` and `pb-fix` never merge or deploy without you.

---

## Getting Started (Let Your Agent Do the Setup)

If you prefer not to write boundary rules or test harnesses by hand, install the skills once on your machine and let your coding agent set up each repository for you.

### One-time machine setup

Clone and build `potetobuild`, then install its 9 opt-in skills across Claude, Antigravity, and Cursor:

```bash
git clone https://github.com/0xTropics/potetobuild.git
cd potetobuild
npm install && npm run build
node dist/cli/index.js install-skills --target all --dry-run
node dist/cli/index.js install-skills --target all
```

*(Note: verify that legacy always-on prompt plugins/hooks are turned off in your agent harness so they don't compete with these on-demand skills.)*

### Option A: Greenfield setup (brand-new project)

For a brand-new app, write your spec first and let `pb-execute` build it step by step in isolated worktree PRs — bootstrapping the repo in Slice 1 and pausing only when a decision, risky approval, or merge needs you.

1. **Create the repository and connect GitHub:** create an empty local repo with an empty initial commit and push `main` so Slice 1 can scaffold cleanly while GitHub Actions already has a `main` branch to compare PRs against:

```bash
git init -b main
git remote add origin <your-github-repo-url>
git commit --allow-empty -m "Initial commit"
git push -u origin main
```

2. **Create `docs/PRD.md` using the PRD template (fresh thread):** give an agent [`templates/PRD.md`](templates/PRD.md) (bundled with `potetobuild`) so it interviews you and writes a complete spec without guessing scope. Commit and push `docs/PRD.md` to `main`.

> Read `templates/PRD.md` from `potetobuild`. Interview me in one short question batch, fill out every section without inventing scope I didn't approve, and save the finished spec to `docs/PRD.md` (with Open Questions set to `None — all resolved.`).

   What `pb-execute` expects in `docs/PRD.md`:
   - **Goals & Out of Scope:** clear v1 deliverables plus explicit non-goals so agents do not invent features.
   - **Folder Boundaries & Stack:** top-level directories (client vs. services vs. database) so Slice 1 can wire `.verify/boundaries.json`.
   - **Core User Flows (`Reach` & `Proof`):** 3–6 flows with IDs so `.verify/feature-map.md` and `--flow <id>` checks map cleanly.
   - **One-Way Doors & Test Isolation:** billing, auth, migrations, and deploy paths, plus local fixture/DB test assumptions for `assertSafeRuntimeEnv()`.
   - **Ordered Vertical PR Slices:** starting with Slice 1 (minimal runnable skeleton + `pb-bootstrap`), with parallel-safe slices marked only where files do not overlap.

3. **Kick off the outer loop (`pb-execute`):** open an orchestrator thread on the repo and say:

> Run `pb-execute` on `docs/PRD.md`.

   From there, `pb-execute` asks any remaining clarifying questions upfront, scaffolds Slice 1 (`pb-bootstrap`) first, works through the ordered slices in isolated worktrees (TDD, `--flow` iteration, full `pb-verify`, independent `pb-grade`), and pings you only for decisions, `one-way-door-approved` labels, and PR merge approvals.

<details>
<summary>Manual greenfield setup (one step at a time)</summary>

Do not run `pb-bootstrap` on a completely empty directory — wait until a minimal runnable skeleton exists so strict boundaries and `.verify/runtime.mjs` immediately validate real code instead of placeholders.

1. Initialize the repo with an empty commit pushed to `main` (see step 1 above) and save your spec in `docs/PRD.md`.
2. Scaffold a minimal walking skeleton on `main` (framework, TypeScript, ESLint 9, test runner, `npm install -D github:0xTropics/potetobuild`, top-level layer folders, and one minimal working route).
3. Branch off `main` (e.g. `chore/potetobuild-bootstrap`) and run `Run pb-bootstrap on this repo`.
4. Inspect `.verify/feature-map.md`, `.verify/one-way-doors.yml`, and `.verify/artifacts/latest/proof.md`, open the PR, add `one-way-door-approved`, and merge.

</details>

### Option B: Brownfield setup (existing project)

For an existing app, add `potetobuild` on its own setup branch, let `pb-bootstrap` wire it around your current code, then hand bugs and small tasks to `pb-fix`.

1. **Install `potetobuild` on a setup branch:** pull your latest default branch, create a dedicated setup branch, and add `potetobuild` as a dev dependency (add `knip` with `npm install -D knip` if you want unused files and exports checked):

```bash
git switch -c chore/potetobuild-bootstrap
npm install -D github:0xTropics/potetobuild
```

2. **Run `pb-bootstrap` (fresh thread on that branch):** tell your agent:

> Run `pb-bootstrap` on this repo.

   It reads your existing config, layout, and sensitive paths (migrations, billing, auth, deploys), wires `potetobuild/eslint` without breaking current code, documents 3–5 real user flows in `.verify/feature-map.md`, and builds an offline-isolated `.verify/runtime.mjs` that boots the app locally and writes `.verify/artifacts/latest/proof.md`. Review those files and `.verify/one-way-doors.yml`, open the PR, add `one-way-door-approved` once checks pass, and merge.

3. **Hand off bugs and small tasks (`pb-fix`):** open an orchestrator thread on the repo and paste one bug, error, or screenshot:

> Run `pb-fix` on this bug/screenshot: <describe the bug or attach the screenshot>

   For a batch from a client, fill in [`templates/FIX-REQUEST.md`](templates/FIX-REQUEST.md) (one entry per bug or small feature) and say:

> Run `pb-fix` on the items in this fix request: <paste the filled-in FIX-REQUEST.md>

   What `pb-fix` expects in a fix request:
   - **Where / Flow:** the page, route, or `.verify/feature-map.md` flow id, plus the steps to reach it.
   - **What's wrong / Goal:** what happens now (bug) or the small change wanted (feature).
   - **Expected behavior:** what should happen once the item is done.
   - **Screenshot / Error log:** a screenshot, console error, or stack trace, or "none".
   - **Out of scope / Do not touch:** files, pages, copy, or behavior that must stay as they are.
   - **Constraints & Decisions (batches):** priority, deadline, copy or design rules, and decisions already made.

   `pb-fix` checks readiness and upgrade gaps first, reproduces each bug RED (failing test or Playwright repro) before fixing, asks its clarifying questions in one batch, runs separate worktrees in parallel only for items whose files do not overlap, runs `pb-ratchet` plus a full `pb-verify` and `pb-grade` for each PR, and ends with one review table (PR, proof verdict, grade, one-way-door flag, CI status). It never merges or deploys without you.

<details>
<summary><code>pb-upgrade</code> and manual brownfield setup</summary>

**Upgrading an older bootstrapped repo (`pb-upgrade`).** `potetobuild status` reports an `upgradeWarning` when a bootstrapped repo is behind the installed CLI (an older `potetobuild` version, a `.verify/runtime.mjs` without the env guard or `--flow` support, a Next.js `typecheck` without `next typegen`, or a CI workflow without the pre-install guard). `pb-guide` and `pb-fix` surface the same warning, and also flag repos too old to have `status` at all (pre-`v0.3.0`). Open a fresh thread and tell your agent:

> Run `pb-upgrade` on this repo.

The upgrade lands in its own standalone PR (for example `chore/potetobuild-upgrade-v0.5.1`), patches only the reported gaps without touching your custom boundary rules, one-way doors, or feature-map flows, and needs the `one-way-door-approved` label because it changes `package.json`, the lockfile, and usually `.verify/runtime.mjs` or CI. Start other work from the default branch after it merges.

If production runs directly from a git checkout of the repo, sync that checkout after the merge with `npm install --no-audit --no-fund` instead of `npm ci`. `npm ci` deletes `node_modules` first, which can break the running app.

**Manual brownfield setup (one step at a time).**

1. Pull your default branch, create `chore/potetobuild-bootstrap`, and run `npm install -D github:0xTropics/potetobuild` (plus `npm install -D knip` if wanted).
2. Run `Run pb-bootstrap on this repo` in a fresh thread on that branch. It allowlists justified pre-existing timers (`allowTimersInFiles`) while keeping `banTimers: true` on new files (or notes if your repo needs an ESLint 9 flat-config upgrade first), wires `check:deadcode` if `knip` is installed, keeps `AGENTS.md` at `<= 120` lines (moving bulky docs under `docs/` if needed), and links `CLAUDE.md`.
3. Inspect `.verify/feature-map.md`, `.verify/one-way-doors.yml`, and `.verify/artifacts/latest/proof.md`, open the PR, add `one-way-door-approved`, and merge.

</details>

### Day-to-day feature loop (greenfield and brownfield)

Once bootstrapped, use the same lean loop for every feature or bug fix (one fresh thread + branch per task). If you lose track of where you are, run `pb-guide` (or `npx potetobuild status`) and it tells you which of these steps is next:

1. **Build normally** on a new branch off your default branch (updating `.verify/feature-map.md` and `.verify/runtime.mjs` whenever user flows change). While iterating, `npm run verify:runtime -- --flow <id>` re-runs one flow; that proof is `partial` and does not count as verified.
2. **Run `pb-verify`** when finished (a full, unfiltered run), then inspect `.verify/artifacts/latest/proof.md` (verdict banner, flagged doors, inline screenshots, and user-flow diagram).
3. **Run `pb-grade`** for an independent cross-model review with zero builder memory; fix any real findings. The verdict is recorded in `.verify/artifacts/latest/grade.json` so `potetobuild status` knows the change was reviewed.
4. **Run `pb-ratchet` (and `pb-no-comments`)** whenever you or a reviewer catch a repeatable bug or leftover workaround so it becomes a permanent check.
5. **Open the PR on GitHub:** routine reversible changes pass CI automatically; high-impact changes pause until you add `one-way-door-approved`.

To hand off a whole spec or a batch of bugs instead of one task at a time, run `pb-execute` (greenfield: builds a PRD as ordered, verified PRs) or `pb-fix` (brownfield: reproduces, fixes, and verifies each bug or task). Both follow the same loop for every PR and stop for your approval before each merge.

<details>
<summary>Manual CLI setup (for developers)</summary>

Preview and scaffold config files directly without an agent:

```bash
npx potetobuild init . --stack nextjs --dry-run
npx potetobuild init . --stack nextjs
```

Note: Starter `.verify/feature-map.md`, `.verify/boundaries.json`, and `.verify/runtime.mjs` files are intentionally strict unconfigured templates — tailor them to your repository before running `check-boundaries --strict-unused`, `check-repo`, or `verify:runtime`.

</details>

---

## What It Covers Today (and What It Doesn't Yet)

To be clear about current boundaries and scope:

- **What `potetobuild` delivers today (the inner-loop trust foundation):**
  - Enforced module boundaries, raw-timer/hook footgun rules, excuse-comment elimination, optional `knip` dead-code detection (`verify:static`), a `<= 120`-line `AGENTS.md` cap, user-perspective Feature Maps, human-first Visual Proof Bundles (plain-English merge verdict, flagged door reasons, inline screenshots, and optional user-flow diagrams), and the `pb-ratchet` loop — directly implementing Layers 1–4 of poteto's talk.
  - Added guardrails for solo or less-technical owners: one-way-door PR checks (with `one-way-door-approved` gating in GitHub Actions) and fresh cross-model grading (`pb-grade`).
  - Outer-loop orchestration that keeps the owner in charge: `pb-execute` builds a greenfield PRD as ordered, verified PR slices in isolated worktrees, and `pb-fix` turns brownfield bug reports, screenshots, and task lists into reproduced, ratcheted, verified PRs. Both require a full unfiltered `pb-verify` and a `pb-grade` per PR and never merge without the owner.
  - Runtime isolation and partial-proof gating: `assertSafeRuntimeEnv` stops `.verify/runtime.mjs` before it touches live payment keys or hosted databases, and `--flow` runs are recorded as `partial` so `status` stays at `needs-verify` until a full run passes. potetobuild's own `verify:runtime` runs 11 red-to-green proofs, including both of these.
  - Upgrade gap detection for older setups (`v0.5.0`): `status` compares a bootstrapped repo with the installed CLI and reports the gaps in `facts.upgrade` plus an `upgradeWarning`, without changing the stage. The `pb-upgrade` skill closes those gaps on a standalone PR, and `pb-guide`, `pb-fix`, and `pb-execute` recommend it before new work starts.
- **What is not built in `v0.5.x`:**
  - **Formal verification & UI fuzzing:** poteto's talk mentions experimenting with TLA+, Lean, and Bombadil UI property fuzzing; these stay out of scope, and `potetobuild` focuses on deterministic lint, dead-code, boundary, test, and scripted runtime checks.
  - **Autonomous merging & CI runtime uploads:** `pb-execute` and `pb-fix` open PRs, but merging and deploying always wait for the owner, and nothing auto-fuzzes releases. The starter CI workflow runs one-way-door classification and `verify:static` (not `verify:runtime` or screenshot uploads).
  - **Dedicated interactive `state-chart` skill & skill eval harness:** `proof.md` can render a Mermaid `flowDiagram`, while a standalone `state-chart` skill and automated skill-eval harness are not included yet.
  - **Stack & harness assumptions:** built around TypeScript/JavaScript + npm + ESLint 9 flat config. All CLI checks and five skills (`pb-bootstrap`, `pb-verify`, `pb-ratchet`, `pb-no-comments`, `pb-guide`) work across any harness, while `pb-grade` currently dispatches T3 Code's `delegate_task` tool, `pb-execute` / `pb-fix` rely on T3 Code's worktree-thread, delegate, and pull-request tools, and `pb-upgrade` uses `pb-grade` and T3 Code's pull-request tools.

---

## Part 2: Technical Architecture

### Package layout and self-enforced layers

`potetobuild` enforces its own module boundaries in [`.verify/boundaries.json`](.verify/boundaries.json) via `potetobuild check-boundaries . --strict-unused`:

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

#### 4. Runtime Verification & Human-First Visual Proof Bundles (`potetobuild/verify`, `src/verify/index.ts`, `src/core/proof.ts`)
- **Process lifecycle helpers**:
  - `startManagedProcess`: spawns commands in a detached process group on POSIX, streams stdout/stderr to a log file, merges `options.env` onto `process.env` (deleting keys set to `undefined`), and supports `inheritEnv: false` for a clean `{}` environment.
  - `stopManagedProcess`: sends `SIGTERM` to the full process group, waits `graceMs`, and escalates to `SIGKILL` if still alive.
  - `waitForHttpReady` and `waitForLogPattern`: poll readiness with timeouts.
- **Runtime isolation guard** (`src/core/env-guard.ts`, re-exported from `potetobuild/verify`):
  - `checkRuntimeEnv(env, options)` flags live payment keys (`sk_live_`, `pk_live_`, `rk_live_`, `whsec_live_`), database URL keys (`DATABASE_URL`, `DIRECT_URL`, `POSTGRES_*`, `MONGODB_URI`, `REDIS_URL`) and hosted-backend keys (`SUPABASE_URL`, `CONVEX_URL`, `UPSTASH_REDIS_REST_URL`, and others) that are not local, and any other `*_URL` that points at a known hosted database domain. Local hosts, `.localhost`, Unix socket paths (`?host=/tmp`), `file:`, `:memory:`, and `allowedHosts` pass.
  - `assertSafeRuntimeEnv(env, options)` throws with each variable name and reason, never the value or credentials. The starter `.verify/runtime.mjs` from `init` calls it before running any flow.
- **Flow filtering**:
  - `parseRuntimeArgs(argv)` reads `--flow <id>`, `--flow=<id>`, comma-separated or repeated values, and `--list-flows`; `selectRuntimeFlows(flows, requested)` matches by `id`, `name`, or slugified `name` (case-insensitive), keeps the declared order, reports whether the run is `filtered`, and throws on an unknown flow with the list of available ids.
  - `finalize({ filteredFlows })` records the flows that ran; `proof.md` then shows a `PARTIAL RUN — Filtered to: ...` verdict and a `Filtered Flows` line instead of `SAFE TO MERGE` or `CHECKS PASSED`. The starter `.verify/runtime.mjs` supports `--flow` and `--list-flows`.
- **Visual Proof Bundles**:
  - `createProofRun(baseArtifactsDir, repoName, runLabel)` creates a timestamped run directory under `.verify/artifacts/<timestamp>/`, records `saveArtifact(...)` entries and checks with `CheckStatus` (`"PASS" | "FAIL" | "SKIPPED"`), writes `proof.json` and `proof.md` (`renderProofMarkdown`), validates everything with `validateProofBundle`, and updates `.verify/artifacts/latest/`. Inside a git work tree, `finalize` also records `workTreeFingerprint` (`computeWorkTreeFingerprint`): a hash of the path and content of every tracked or untracked, non-ignored file, which `potetobuild status` uses to tell whether the files changed after the proof.
  - `describeHumanVerdict(bundle)` derives a plain-English callout at the top of `proof.md` (`SAFE TO MERGE`, `NEEDS YOUR REVIEW`, `PASS WITH SKIPPED CHECKS`, `CHECKS PASSED`, or `DO NOT MERGE`) alongside indented `doorsReasons` items beneath `Door Classification` when set.
  - `renderProofMarkdown` emits a `## Visual Proof` section before `## Checks` whenever `screenshot` artifacts (embedded with segment-encoded relative image links) or an optional Mermaid `flowDiagram` are present.
  - `SKIPPED` checks require a `details` reason (at least 5 non-whitespace characters), `overallStatus` evaluates to `"FAIL"` if any check failed or every check was skipped, and `validateProofBundle` validates `doorsStatus`, `doorsReasons`, `flowDiagram` (rejecting empty strings or triple backticks), `isSubpath` artifact containment, and non-empty artifact files.

#### 5. One-Way-Door PR Classifier & CI Workflow (`src/core/doors.ts`, `templates/github/potetobuild-ci.yml`)
- `evaluateOneWayDoors` inspects changed files (and unified diffs when rules define `contentPatterns`) and returns `TWO_WAY_DOOR` (exit `0`), `HUMAN_REVIEW_REQUIRED` (exit `2`, matched by `path` or `unverified-content` when diff text is unavailable), or error (exit `1`).
- Starter `.verify/one-way-doors.yml` flags `knip.json` and `knip.config.*` alongside dependencies, verification configs, billing/auth paths, DB migrations, and destructive SQL patterns.
- `templates/github/potetobuild-ci.yml` protects against self-bypassing PRs in two stages:
  1. Before `npm ci` runs install scripts, diffs `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `.npmrc`, and `.github/workflows/potetobuild-ci.yml` against `origin/${BASE_REF}...HEAD` and blocks without the `one-way-door-approved` label.
  2. Extracts `origin/${BASE_REF}:.verify/one-way-doors.yml` (falling back to `.verify/one-way-doors.yml` if newly added), runs `check-doors --base origin/${BASE_REF}`, blocks `HUMAN_REVIEW_REQUIRED` (exit `2`) without `one-way-door-approved`, and then runs `npm run verify:static`.

#### 6. Dead-Code Integration (`knip`) & Skill Installer (`src/cli/index.ts`, `src/core/skills.ts`)
- **`knip` detection in `potetobuild init`**: when `knip` is listed in `dependencies`/`devDependencies` and neither `check:deadcode` nor `knip` exists in `scripts`, `init` adds `"check:deadcode": "knip"` and wires it into `verify:static` (or reuses an existing `knip` / `check:deadcode` script). Otherwise it leaves `verify:static` unbroken and emits an optional `knip` install note. `potetobuild` itself enables `knip` via `knip.json` and `npm run check:deadcode`.
- **Next.js `typecheck` hygiene in `potetobuild init`**: on the `nextjs` stack, a missing or plain `tsc --noEmit` `typecheck` (or `type-check`) script becomes `next typegen && tsc --noEmit`, so a fresh CI checkout regenerates the gitignored `next-env.d.ts` before `tsc` runs and static asset imports (`@assets/...`) still typecheck. Any other custom script is left untouched and `init` prints a note suggesting the `next typegen &&` prefix; `next typegen` needs Next.js 15.5+, so repos whose `next` range starts below 15.5 (for example `15.2.3` or `>=14 <15`) keep their script and only get a note.
- **`installSkills`**: validates each `skills/<name>/SKILL.md` (requiring `disable-model-invocation: true`) and creates (or dry-runs / uninstalls) symlinks under `--target` targets: `~/.claude/skills` (`claude`), `~/.gemini/config/skills` (`antigravity`), `~/.cursor/skills` (`cursor`), or `all`. With all 9 skills, `--target all` creates 27 symlinks.

#### 7. Workflow Stage Report (`potetobuild status`, `src/core/status.ts`)
- `potetobuild status [dir] [--base <ref>] [--json]` reads git and file state (no network, no writes) for the repository that contains `dir` (so it also works from a subdirectory) and reports exactly one stage, the signals it observed, one next step, and whether to stay in the current thread or open a fresh one:

| Stage | Meaning |
| --- | --- |
| `empty-repo` | No spec, no `package.json`, no `.verify/` |
| `spec-only` | `docs/PRD.md` or `docs/spec.md` exists, no `package.json` |
| `needs-bootstrap` | Project files exist, no `.verify/` config (leftover `.verify/artifacts/` alone does not count) |
| `ready-for-task` | Bootstrapped, clean, nothing ahead of the base branch |
| `needs-verify` | Uncommitted files or commits ahead of base, and the latest Proof Bundle is missing, invalid, failing, `partial` (ran only `--flow`-filtered flows), or was written for different file contents |
| `needs-grade` | The latest Proof Bundle passes and the work tree is unchanged since it was written, but no `PASS` grade written after that proof is recorded |
| `ready-for-pr` | Passing fresh proof plus `{"verdict": "PASS"}` in `.verify/artifacts/latest/grade.json` |
| `merged-cleanup` | A clean non-default branch whose work is provably in the base branch (see below) |

- **Split of responsibilities**: `src/cli/index.ts` gathers git facts (branch, default branch, base ref, ahead/behind counts, uncommitted files, linked worktree, deleted upstream, whether the branch's changes are already in the base); `src/core/status.ts` reads file and proof facts (`readRepoFileFacts`, `readProofFacts`) and classifies them (`classifyRepoStatus`, `renderRepoStatusText`).
- **Proof freshness** is content-based: `status` recomputes the work tree fingerprint and compares it with the `workTreeFingerprint` stored in `.verify/artifacts/latest/proof.json`. Any edit, addition, rename, or deletion of a tracked or untracked, non-ignored file after the proof makes it stale, including a later commit that reverts a file, a hard reset, or a merge. Committing or staging verified work, file timestamps, and switching branches and back do not. Ignored files (build output, `.env`) are not part of the fingerprint, and a Proof Bundle without one (written by an older potetobuild or outside git) is treated as `needs-verify`. The fingerprint reads every non-ignored file, so `status` takes longer on very large repositories.
- **Grade record**: `pb-grade` writes `grade.json` next to the proof it reviewed. A grade only counts when the file's modification time is later than the proof's `timestamp`, so a grade for an older proof never carries over to a new one, even when a run directory is reused.
- **Merged cleanup** is only reported when deleting the branch would lose nothing: the branch has no commits of its own and either its upstream branch is gone or the base reached it through a merge commit, or it has commits that changed at least one file and every file they changed is identical in the base (a squash or rebase merge). A branch with a deleted upstream whose commits are not in the base (a closed, unmerged PR) stays in the normal flow with a "do not delete" signal, and a new branch cut from a stale base is `ready-for-task`.
- **One-way doors**: changed files are evaluated against `.verify/one-way-doors.yml`; on `HUMAN_REVIEW_REQUIRED`, the report adds a warning that the PR needs the `one-way-door-approved` label. If that config is missing or cannot be parsed, the report warns that one-way doors were not checked instead of staying silent. `status` always exits `0` unless it hits an error (exit `1`).
- **Upgrade gaps** (`src/core/upgrade.ts`): in a bootstrapped repo, `readUpgradeFacts` compares the repo with the running CLI and lists gaps by id: `potetobuild-version` (installed version, or the version in the `package.json` spec or git tag, is older), `runtime-env-guard` and `runtime-flow-filter` (`.verify/runtime.mjs` lacks `assertSafeRuntimeEnv` or `parseRuntimeArgs`/`selectRuntimeFlows`), `nextjs-typegen` (Next.js 15.5+ `typecheck` without `next typegen`), and `ci-pre-install-guard`. `status --json` returns them in `facts.upgrade` (`needsUpgrade`, `gaps`), and the report adds an `Upgrade check` signal and an `upgradeWarning` recommending `pb-upgrade` on a standalone PR. Gaps never change the stage or the next step. The potetobuild repository itself and unbootstrapped repos report no gaps.
- **Default branch**: the branch `--base` names, else `origin/HEAD`, then `main`/`master`. When none of those exist (for example a `trunk` repository with no `origin/HEAD`), `status` does not assume the current branch is the default: it says the default branch could not be determined and asks for `--base <default-branch>` (or `git remote set-head origin -a` once).

---

## CLI Reference

```text
potetobuild init [dir] [--stack nextjs|node|generic] [--dry-run] [--force] [--json]
potetobuild check-doors [--base <ref>] [--files <csv>] [--config <path>] [--cwd <dir>] [--json]
potetobuild check-boundaries [dir] [--config <path>] [--strict-unused] [--json]
potetobuild check-repo [dir] [--json]
potetobuild proof-summary --run-dir <dir> [--json]
potetobuild status [dir] [--base <ref>] [--json]
potetobuild install-skills [--target claude|antigravity|cursor|all] [--home <dir>] [--dry-run] [--uninstall] [--json]
```

Exit codes for `check-doors`: `0` = `TWO_WAY_DOOR`, `2` = `HUMAN_REVIEW_REQUIRED`, `1` = error.

---

## Self-Verification

`potetobuild` verifies itself with its own static and runtime gates:

```bash
npm run verify
```

This runs `verify:static` (`typecheck`, `build`, `lint`, `check:deadcode`, `check:repo`, `check:boundaries` with `--strict-unused`, `vitest run`) followed by [`scripts/verify-runtime.mjs`](scripts/verify-runtime.mjs), which scaffolds a temporary Next.js-style fixture app and executes 11 red-to-green proofs (including headless Chromium checks, the runtime env guard, `--flow` partial-proof gating, and upgrade gap detection against temp git repos) and writes a Proof Bundle with inline screenshots and a Mermaid flow diagram to `.verify/artifacts/latest/proof.md` (`.verify/artifacts/` is gitignored).
