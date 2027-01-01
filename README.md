<p align="center">
  <img src="docs/assets/hero-banner.png" alt="potetobuild — Visual proof for AI-built code" width="100%" />
</p>

# potetobuild

**Guardrails and visual proof for TypeScript, React, and Next.js apps built with Claude Code, Gemini, Codex, and Cursor** — adapted from Lauren Tan's (`poteto`'s) talk [*"All Code Is Slop (Except Mine)"*](https://www.youtube.com/watch?v=O_zcc6Xl12g).

Instead of reading hundreds of lines of AI-written code, you check three plain answers before merging any pull request: **Did the automatic checks pass?** **Does the Proof Bundle show the real app working?** **Did the AI touch anything risky (auth, billing, database, dependencies)?**

[Quick Start](#quick-start) · [Automated Loops](#the-two-automated-loops) · [Commands](#all-10-agent-commands) · [Limitations](#limitations--what-it-does-and-doesnt-do) · [Technical Reference](#technical-reference)

---

## Why potetobuild?

Writing longer rules into `AGENTS.md` or `CLAUDE.md` does not stop AI coding agents from taking shortcuts or breaking live apps. `potetobuild` invests in the repository's **environment** instead — putting most trust in automatic checks and live proof, while keeping prompts short and opt-in:

![Environment Over Prompts — The Trust Pyramid](docs/assets/trust-pyramid.png)

- **Visual proof before you merge:** Every change runs your real app locally and saves screenshots, check results, and a plain-English merge verdict (`SAFE TO MERGE` or `NEEDS YOUR REVIEW`) in `.verify/artifacts/latest/proof.md`.
- **Safe from production accidents:** The proof runner blocks live payment keys (such as `sk_live_...`) and hosted database/backend URLs before any test boots — never leaking secret values.
- **Automatic pause on risky edits:** Changes to logins, billing, database migrations, lockfiles, or CI pause GitHub merges until you add the `one-way-door-approved` label.
- **Fresh second opinion (`pb-grade`):** An agent never grades its own work; a fresh reviewer model with zero builder history audits the diff and Proof Bundle first.

---

## Quick Start

Install `potetobuild` once on your machine and link its 10 opt-in commands for your coding agents:

```bash
git clone https://github.com/0xTropics/potetobuild.git
cd potetobuild
npm install && npm run build
node dist/cli/index.js install-skills --target all
# Optional: expose `potetobuild` globally on PATH for `potetobuild init-repo`
npm link
```

- **Claude Code, Gemini (Antigravity), and Cursor:** linked automatically by `install-skills --target all` into `~/.claude/skills`, `~/.gemini/config/skills`, and `~/.cursor/skills` (preview first with `--dry-run`).
- **Codex:** point Codex directly at any [`skills/pb-*/SKILL.md`](skills/) file (`install-skills` currently targets Claude Code, Gemini/Antigravity, and Cursor).
- **Important:** disable legacy always-on prompt plugins/hooks in your harness so nothing competes with these on-demand commands.

---

## The Two Automated Loops

Most builders work through one of two hands-off loops: **`pb-execute`** to build a new project from a spec, or **`pb-fix`** to fix bugs and ship tasks on an existing project. Neither loop ever merges a PR or deploys without you.

![Automated loops for new apps (pb-execute) and existing apps (pb-fix)](docs/assets/automated-loops.png)

### Option A: Building a new app (`pb-execute`)

Start from a short spec and let `pb-execute` build your app in small, tested, independently graded PRs — pausing only for your product decisions, risky approvals, and merges.

1. **Initialize a fresh repo** (creates `.gitignore`, starter `AGENTS.md` + `CLAUDE.md`, `main` commit, private GitHub repo, and `one-way-door-approved` label) by running `potetobuild init-repo` in the new folder (or `node <potetobuild-dir>/dist/cli/index.js init-repo` if not `npm link`ed, or `Run pb-init` in an agent thread):

```bash
potetobuild init-repo
```

2. **Create `docs/PRD.md`** in a fresh agent thread using [`templates/PRD.md`](templates/PRD.md), then commit and push `docs/PRD.md` to `main`:

> Read `templates/PRD.md` from `potetobuild`. Interview me in one short question batch, fill out every section without inventing scope I didn't approve, and save the finished spec to `docs/PRD.md` (with Open Questions set to `None — all resolved.`).

3. **Run `pb-execute`** in an orchestrator thread on your repo:

> Run `pb-execute` on `docs/PRD.md`.

`pb-execute` asks any remaining clarifying questions upfront, scaffolds a runnable starter + `pb-bootstrap` as Slice 1, works through vertical PR slices (TDD, `--flow` checks, full `pb-verify`, fresh `pb-grade`), and stops for your approval before merging.

<details>
<summary>What <code>pb-execute</code> expects in <code>docs/PRD.md</code> &amp; manual greenfield setup</summary>

**What `pb-execute` expects in `docs/PRD.md`:**
- **Goals & Out of Scope:** clear v1 deliverables plus explicit non-goals so agents do not invent features.
- **Folder Boundaries & Stack:** top-level directories (client vs. services vs. database) so Slice 1 can wire `.verify/boundaries.json`.
- **Core User Flows (`Reach` &amp; `Proof`):** 3–6 flows with IDs so `.verify/feature-map.md` and `--flow <id>` checks map cleanly.
- **One-Way Doors &amp; Test Isolation:** billing, auth, migrations, and deploy paths, plus local fixture/DB test assumptions for `assertSafeRuntimeEnv()`.
- **Ordered Vertical PR Slices:** starting with Slice 1 (minimal runnable skeleton + `pb-bootstrap`), with parallel-safe slices marked only where files do not overlap.

**Manual greenfield setup (one step at a time):**

Do not run `pb-bootstrap` on a completely empty directory — wait until a minimal runnable skeleton exists so strict boundaries and `.verify/runtime.mjs` validate real code instead of placeholders.

1. Initialize the repo with an empty commit pushed to `main` and save your spec in `docs/PRD.md`.
2. Scaffold a minimal walking skeleton on `main` (framework, TypeScript, ESLint 9, test runner, `npm install -D github:0xTropics/potetobuild`, top-level layer folders, and one minimal working route).
3. Branch off `main` (e.g. `chore/potetobuild-bootstrap`) and run `Run pb-bootstrap on this repo`.
4. Inspect `.verify/feature-map.md`, `.verify/one-way-doors.yml`, and `.verify/artifacts/latest/proof.md`, open the PR, add `one-way-door-approved`, and merge.

</details>

### Option B: Fixing or adding to an existing app (`pb-fix`)

Wire `potetobuild` around an existing codebase once, then hand individual bug screenshots or client task lists straight to `pb-fix`.

1. **Add `potetobuild` on a setup branch** (optionally add `knip` with `npm install -D knip` to catch unused files and exports):

```bash
git switch -c chore/potetobuild-bootstrap
npm install -D github:0xTropics/potetobuild
```

2. **Bootstrap the repo** in a fresh thread on that branch, then review the generated `.verify/` files, open the PR, add `one-way-door-approved`, and merge:

> Run `pb-bootstrap` on this repo.

3. **Hand off bugs, screenshots, or task batches** in an orchestrator thread on your repo:

> Run `pb-fix` on this bug/screenshot: &lt;describe the bug or attach the screenshot&gt;

For a multi-item client batch, fill in [`templates/FIX-REQUEST.md`](templates/FIX-REQUEST.md) and paste it with:

> Run `pb-fix` on the items in this fix request: &lt;paste the filled-in FIX-REQUEST.md&gt;

`pb-fix` checks readiness and upgrade gaps first, reproduces each bug with a failing test before fixing, turns repeatable mistakes into permanent checks (`pb-ratchet`), runs a full `pb-verify` and fresh `pb-grade`, and gives you one summary table of PRs to approve.

<details>
<summary>Multi-item fix requests, upgrading older repos (<code>pb-upgrade</code>), &amp; manual brownfield setup</summary>

**What `pb-fix` expects in a fix request:**
- **Where / Flow:** the page, route, or `.verify/feature-map.md` flow id, plus the steps to reach it.
- **What's wrong / Goal:** what happens now (bug) or the small change wanted (feature).
- **Expected behavior:** what should happen once the item is done.
- **Screenshot / Error log:** a screenshot, console error, or stack trace, or "none".
- **Out of scope / Do not touch:** files, pages, copy, or behavior that must stay as they are.
- **Constraints &amp; Decisions (batches):** priority, deadline, copy or design rules, and decisions already made.

**Upgrading an older bootstrapped repo (`pb-upgrade`):**

`potetobuild status`, `pb-guide`, and `pb-fix` report an `upgradeWarning` when a repo's setup is behind the installed CLI (and flag pre-`v0.3.0` repos that lack `status`). Open a fresh thread and run:

> Run `pb-upgrade` on this repo.

The upgrade lands in its own standalone PR (e.g. `chore/potetobuild-upgrade-v0.5.1`), patches only the reported gaps without overwriting custom boundary rules, doors, or runtime flows, and requires the `one-way-door-approved` label. If production runs directly out of a git checkout, sync after merging with `npm install --no-audit --no-fund` instead of `npm ci` (since `npm ci` deletes `node_modules` first).

**Manual brownfield setup (one step at a time):**

1. Pull your default branch, create `chore/potetobuild-bootstrap`, and run `npm install -D github:0xTropics/potetobuild` (plus `npm install -D knip` if wanted).
2. Run `Run pb-bootstrap on this repo` in a fresh thread on that branch. `pb-bootstrap` inspects `package.json`, framework configs, tests, directory layout, irreversible paths, and 3–5 core flows; configures `.verify/boundaries.json`, `.verify/one-way-doors.yml`, `.verify/feature-map.md`, `.verify/runtime.mjs` (using `potetobuild/verify` with `assertSafeRuntimeEnv()`, `parseRuntimeArgs()`, and `selectRuntimeFlows()`), `.github/pull_request_template.md`, and `.github/workflows/potetobuild-ci.yml`; wires `potetobuild/eslint` (allowlisting justified pre-existing timers in `allowTimersInFiles` while keeping `banTimers: true` on new files, or flagging if an ESLint 9 flat-config upgrade is needed first) and `"check:deadcode": "knip"` if wanted; keeps `AGENTS.md` at `<= 120` lines and links `CLAUDE.md`; and runs `verify:static`, `verify:runtime`, and `potetobuild proof-summary` before opening the bootstrap PR.
3. Inspect `.verify/feature-map.md`, `.verify/one-way-doors.yml`, and `.verify/artifacts/latest/proof.md`, open the PR, add `one-way-door-approved`, and merge.

</details>

### Lost? Ask `pb-guide`

At any point, tell your agent:

> Run `pb-guide`

It inspects `potetobuild status`, tells you in plain English where the repo stands, whether to stay in the current thread or start fresh, and drafts the exact prompt for the next step.

---

## All 10 Agent Commands

All 10 skills in [`skills/`](skills/) are strictly opt-in (`disable-model-invocation: true`) so they never hijack normal edits, and `pb-execute` / `pb-fix` / `pb-upgrade` never merge or deploy without you.

| Command | When to use it | What your agent does |
| --- | --- | --- |
| `pb-init` | Brand-new empty folder | Verifies `pb-*` skill links and runs `potetobuild init-repo` (`.gitignore`, starter `AGENTS.md`/`CLAUDE.md`, `main`, private GitHub repo, `one-way-door-approved` label) |
| `pb-execute` | Build a new app from `docs/PRD.md` | Asks questions once upfront, builds ordered vertical PR slices in isolated worktrees with TDD, full `pb-verify`, and `pb-grade` |
| `pb-fix` | Fix a bug, screenshot, or task batch | Reproduces bugs RED first, fans non-overlapping items into parallel worktrees, ratchets fixes, and returns one PR table |
| `pb-bootstrap` | First time on any repo | Sets up boundaries, one-way doors, ESLint rules, CI, `.verify/feature-map.md`, and `.verify/runtime.mjs` |
| `pb-guide` | Unsure what to do next | Reads `potetobuild status`, names the single next step, and drafts the prompt for the next thread |
| `pb-verify` | After finishing a feature or fix | Checks one-way doors, runs all static checks plus a full unfiltered runtime proof, and verifies `proof.md` |
| `pb-grade` | Before opening or merging a PR | Sends the diff and Proof Bundle to a fresh model from another provider with zero builder history |
| `pb-ratchet` | Whenever you catch a mistake | Turns feedback into a permanent rule/test, proves it catches the bug, and sweeps matching shortcuts out |
| `pb-no-comments` | Tidy up after fast iteration | Strips stale narration or excuse comments and fixes any shortcuts those comments were hiding |
| `pb-upgrade` | Repo setup is behind the CLI | Bumps `potetobuild` on its own PR and patches only reported gaps without touching custom rules or flows |

Every skill except `pb-guide` ends with a short "What's next" note pointing to the following step.

---

## Limitations — What It Does (and Doesn't Do)

Being explicit about boundaries in `v0.5.x`:

- **Supported stack:** Built around **TypeScript / JavaScript, React, and Next.js** using **npm** and **ESLint 9** flat config. Repos on ESLint 8 need an ESLint 9 flat-config upgrade before `potetobuild/eslint` rules can be wired.
- **Agent & harness portability:**
  - All CLI checks and 6 skills (**`pb-init`**, **`pb-bootstrap`**, **`pb-verify`**, **`pb-ratchet`**, **`pb-no-comments`**, **`pb-guide`**) work across **Claude Code, Gemini, Codex, and Cursor**.
  - **`pb-execute`**, **`pb-fix`**, **`pb-grade`**, and the review/PR steps in **`pb-upgrade`** currently dispatch **T3 Code**'s orchestration tools (`t3_thread_launch`, `delegate_task`, `pull_request_create`, `watch_pull_request`).
  - `install-skills --target all` links Claude Code, Antigravity/Gemini, and Cursor automatically; for **Codex**, point the agent directly at [`skills/pb-*/SKILL.md`](skills/).
- **Human-in-the-loop merges & deploys:** `potetobuild` opens PRs and blocks risky edits until `one-way-door-approved` is added, but it **never merges PRs or runs deploys automatically**.
- **GitHub CI runs static checks, not browsers:** Starter `.github/workflows/potetobuild-ci.yml` enforces the pre-install door guard, `check-doors`, and `verify:static` — live browser `verify:runtime` and screenshot uploads run locally today.
- **Out of scope:** No formal verification (TLA+, Lean), UI property fuzzing (Bombadil), standalone `state-chart` skill, or automated skill-eval harness in `v0.5.x`.

---

## Technical Reference

<details>
<summary><strong>Day-to-day manual feature loop (one task at a time)</strong></summary>

When working outside `pb-execute` or `pb-fix`, follow this lean loop on a fresh thread and branch off your default branch (run `pb-guide` or `npx potetobuild status` any time to check what is next):

1. **Build normally** (updating `.verify/feature-map.md` and `.verify/runtime.mjs` whenever user flows change). Iterate quickly with `npm run verify:runtime -- --flow <id>`; filtered proofs are marked `partial` and do not count as verified.
2. **Run `pb-verify`** when finished (a full, unfiltered run), then inspect `.verify/artifacts/latest/proof.md` (verdict banner, flagged doors, inline screenshots, and user-flow diagram).
3. **Run `pb-grade`** for an independent cross-model review with zero builder memory; fix real findings and record `.verify/artifacts/latest/grade.json` so `potetobuild status` advances to `ready-for-pr`.
4. **Run `pb-ratchet` (and `pb-no-comments`)** whenever you or a reviewer catch a repeatable bug or leftover workaround.
5. **Open the PR on GitHub:** reversible changes pass CI automatically; `HUMAN_REVIEW_REQUIRED` changes pause until you add `one-way-door-approved`.

</details>

<details>
<summary><strong>What <code>potetobuild</code> puts inside your project</strong></summary>

When bootstrapped in a repository, `potetobuild` adds concrete guardrails that run automatically:

- **Strict folder boundaries (`.verify/boundaries.json`):** Stops an agent from pulling server-only keys, database code, or internal helpers into browser code (and vice versa).
- **Automatic code hygiene (`potetobuild/eslint` &amp; optional `knip`):** Blocks fragile timing workarounds in product code, rejects excuse or stale narration comments, stops agents from silencing warnings without an explicit `@constraint:` reason, and catches dead files/exports.
- **Plain-English feature map (`.verify/feature-map.md`):** Documents user-facing flows with `**Reach:**` and `**Proof:**` entries so builder, proof runner, and reviewer share concrete names.
- **Human-first Visual Proof Bundle (`.verify/runtime.mjs` → `.verify/artifacts/latest/proof.md`):** Boots the app locally, exercises real flows, shuts spawned processes down cleanly, and writes `proof.md` + `proof.json` with a merge verdict, flagged door reasons, inline screenshots, and an optional Mermaid `flowDiagram`.
- **Production-isolation guard (`assertSafeRuntimeEnv`):** Refuses to start `.verify/runtime.mjs` if environment variables hold live payment keys (`sk_live_...`, `pk_live_...`, `rk_live_...`, `whsec_live_...`) or non-local DB/backend URLs; names offending variables without printing secrets or creating artifacts.
- **Single-flow partial proof gating (`--flow`):** Lets builders iterate on one flow cleanly while marking the proof `PARTIAL RUN` so `status` keeps the repo at `needs-verify` until a full run passes.
- **One-way-door safety pauses (`.verify/one-way-doors.yml` + `.github/workflows/potetobuild-ci.yml`):** Blocks PRs touching auth, billing, migrations, lockfiles, verification configs, or CI until a human adds the `one-way-door-approved` label.

</details>

<details>
<summary><strong>CLI Reference &amp; Workflow Status Stages</strong></summary>

```text
potetobuild init [dir] [--stack nextjs|node|generic] [--dry-run] [--force] [--json]
potetobuild init-repo [dir] [--name <repo-name>] [--owner <github-owner>] [--no-github] [--dry-run] [--force] [--json]
potetobuild check-doors [--base <ref>] [--files <csv>] [--config <path>] [--cwd <dir>] [--json]
potetobuild check-boundaries [dir] [--config <path>] [--strict-unused] [--json]
potetobuild check-repo [dir] [--json]
potetobuild proof-summary --run-dir <dir> [--json]
potetobuild status [dir] [--base <ref>] [--json]
potetobuild install-skills [--target claude|antigravity|cursor|all] [--home <dir>] [--dry-run] [--uninstall] [--json]
```

Exit codes for `check-doors`: `0` = `TWO_WAY_DOOR`, `2` = `HUMAN_REVIEW_REQUIRED`, `1` = error.

**Workflow stages (`potetobuild status`):**

| Stage | Meaning |
| --- | --- |
| `empty-repo` | No spec, no `package.json`, no `.verify/` |
| `spec-only` | `docs/PRD.md` or `docs/spec.md` exists, no `package.json` |
| `needs-bootstrap` | Project files exist, no `.verify/` config (leftover `.verify/artifacts/` alone does not count) |
| `ready-for-task` | Bootstrapped, clean, nothing ahead of the base branch |
| `needs-verify` | Uncommitted files or commits ahead of base, and the latest Proof Bundle is missing, invalid, failing, `partial` (ran only `--flow`-filtered flows), or written for different file contents |
| `needs-grade` | Latest Proof Bundle passes and work tree is unchanged since it was written, but no `PASS` grade written after that proof is recorded |
| `ready-for-pr` | Passing fresh proof plus `{"verdict": "PASS"}` in `.verify/artifacts/latest/grade.json` |
| `merged-cleanup` | Clean non-default branch whose work is provably in the base branch (zero unmerged changes) |

- **Exit behavior &amp; warnings:** `potetobuild status` always exits `0` unless it encounters an error (it never fails with exit `2`). When `.verify/one-way-doors.yml` is missing or cannot be parsed, `doorWarning` flags that high-risk changes are not being checked.
- **Proof freshness:** Content-based via `workTreeFingerprint` (hashes paths and contents of all tracked and untracked non-ignored files; ignored files such as build output and `.env` are excluded). Any file edit, addition, rename, deletion, or revert invalidates older proofs, while committing or staging verified work does not. A proof without a `workTreeFingerprint` (written by an older `potetobuild` or outside git) is treated as `unfingerprinted` and stays in `needs-verify`. Because hashing inspects every non-ignored file, `status` runs noticeably slower on very large repositories.
- **Grade freshness:** `grade.json` only counts when its file mtime is strictly later than the proof's `timestamp`.
- **Merged-branch cleanup safety (`merged-cleanup`):** Triggers only when the working tree is clean on a non-default branch whose commits are already in the base branch (commit ancestry or patch equivalence), or when `commitsAhead === 0` and either the upstream branch is gone or the branch sits behind base with a non-base tip (such as an empty/squashed remnant). A branch with unmerged commits ahead — including a closed-unmerged PR whose upstream was deleted — stays protected from cleanup suggestions.
- **Upgrade gaps (`readUpgradeFacts`):** Reported in `facts.upgrade` and `upgradeWarning` without changing the stage or next step:
  - `potetobuild-version`: installed or declared `potetobuild` version is older than the running CLI.
  - `nextjs-typegen`: Next.js 15.5+ project with `tsconfig.json` has a `typecheck`/`type-check` script missing `next typegen`.
  - `runtime-env-guard`: `.verify/runtime.mjs` does not call `assertSafeRuntimeEnv()`.
  - `runtime-flow-filter`: `.verify/runtime.mjs` does not support `--flow` (`parseRuntimeArgs` / `selectRuntimeFlows`).
  - `ci-pre-install-guard`: `.github/workflows/potetobuild-ci.yml` installs dependencies before guarding dependency and CI one-way doors.
- **Default branch:** Resolves `--base`, else `origin/HEAD`, then `main`/`master`; refuses to guess when none exist and prompts for `--base <branch>` or `git remote set-head origin -a`.

</details>

<details>
<summary><strong>Technical Architecture &amp; Subsystems (for contributors)</strong></summary>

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

- **Isolation rules:** `core-isolation` (`src/core/**` cannot import `src/cli/**`, `src/verify/**`, or `src/eslint/**`), `eslint-isolation` (`src/eslint/**` may import `src/core/**` only), and `verify-isolation` (`src/verify/**` cannot import `src/cli/**`).
- **Package exports (`package.json`):** `"."` → `./dist/index.js`, `"./eslint"` → `./dist/eslint/index.js`, `"./verify"` → `./dist/verify/index.js`, bin `"potetobuild"` → `./dist/cli/index.js`.

### Subsystems

1. **Directional Module Boundaries (`src/core/boundaries.ts`, `src/core/glob.ts`):**
   - AST import extraction (`extractImports`) collects static `import`/`export ... from`, dynamic `import()`, and `require()` with `isTypeOnly` flags plus top-of-file `"use client"` / `"use server"` directive detection (`detectFileDirective`) for `fromDirective` and `allowTypeOnly` rules.
   - `tsconfig` path-alias resolution (`findNearestTsconfig`, `loadTsconfigPathAliasesWithFiles`, `loadTsconfigPathAliasesForFile`) walks `extends` and direct `references` and records existing plus missing candidate paths for cache invalidation.
   - `compileGlobMatcher` (`picomatch`) + `escapeNextRouteSegments` treat Next.js App Router segments (`(auth)`, `[id]`, `[...slug]`, `[[...catchall]]`, `(.)photo`) as literals.
   - `--strict-unused` (`checkBoundariesWithReport`, `isWorkspaceDisallowGlob`) catches dead boundary rules and unmatched workspace disallow globs while ignoring `node:*` and external npm packages.

2. **ESLint 9 Flat Config Plugin (`potetobuild/eslint`, `src/eslint/`):**
   - `createPotetoBuildConfig(options)` scopes `ignores` to `"potetobuild/rules"` so downstream lint rules still run on ignored files.
   - `potetobuild/no-cross-boundary-imports`: cached alias resolution (`loadAliasesForFileCached`) validating `exists`, `mtimeNs`, and `size` across tracked `tsconfig` files.
   - `potetobuild/no-footguns`: bans raw `setTimeout`, `setInterval`, `requestAnimationFrame`, and `requestIdleCallback` (`banTimers: true`) plus optional `banUseEffect: true`, with `allowTimersInFiles` / `allowUseEffectInFiles`.
   - `potetobuild/no-excuse-comments`: bans workaround/rationalization comments and unjustified suppressions (`strict`, `requireConstraintTag: "@constraint:"`); bare/self-suppressing directives are caught out-of-band by `findUnjustifiedSuppressions` (`src/core/comments.ts`).

3. **Repository Structure Gate (`src/core/repo-check.ts`):**
   - `checkRepoStructure` validates `AGENTS.md` (`<= 120` lines, non-empty), `.verify/feature-map.md` (`**Reach:**` + `**Proof:**`, zero `<fill ...>` placeholders), `.verify/one-way-doors.yml`, `.verify/boundaries.json` + out-of-band directive scan, `skills/*/SKILL.md` frontmatter, and `verify:static` / `verify:runtime` in `package.json`.

4. **Runtime Verification &amp; Visual Proof Bundles (`potetobuild/verify`, `src/verify/index.ts`, `src/core/proof.ts`, `src/core/env-guard.ts`):**
   - **Process lifecycle:** `startManagedProcess` (detached POSIX process group, log streaming, `env` merge + `inheritEnv: false`), `stopManagedProcess` (`SIGTERM` → `graceMs` → `SIGKILL`), `waitForHttpReady`, `waitForLogPattern`.
   - **Runtime isolation (`checkRuntimeEnv`, `assertSafeRuntimeEnv`):** flags live payment prefixes (`sk_live_`, `pk_live_`, `rk_live_`, `whsec_live_`), non-local database URL keys (`DATABASE_URL`, `DIRECT_URL`, `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `POSTGRES_URL_NON_POOLING`, `MONGODB_URI`, `REDIS_URL`), hosted backend keys (`SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_URL`, `CONVEX_URL`, `NEXT_PUBLIC_CONVEX_URL`, `UPSTASH_REDIS_REST_URL`, `TURSO_DATABASE_URL`, `LIBSQL_URL`, `PLANETSCALE_DATABASE_URL`), and any `*_URL` pointing at known hosted DB suffixes (never printing values or credentials). Local hosts, `.localhost`, Unix socket queries (`?host=/tmp`), `file:`, `:memory:`, and `allowedHosts` pass; additional repo keys can be passed via `{ dbUrlKeys, backendUrlKeys }`.
   - **Flow filtering (`parseRuntimeArgs`, `selectRuntimeFlows`):** reads `--flow <id>` (comma-separated or repeated) and `--list-flows`. `selectRuntimeFlows` matches case-insensitively by `id`, `name`, or slugified `name` in configured order, throwing an error with available IDs if any requested flow is unknown. `finalize({ filteredFlows })` marks filtered runs as `PARTIAL RUN` rather than `SAFE TO MERGE`.
   - **Proof Bundle (`createProofRun`, `renderProofMarkdown`, `validateProofBundle`, `describeHumanVerdict`):** saves timestamped runs + `.verify/artifacts/latest/`, computes `workTreeFingerprint`, embeds segment-encoded screenshot links and optional Mermaid `flowDiagram`, validates `SKIPPED` reasons (`>= 5` non-whitespace chars), enforces `isSubpath` artifact safety, and refuses empty artifact files. `finalize` marks `overallStatus` as `FAIL` if any check failed or if zero checks passed (including when every check is `SKIPPED`). `describeHumanVerdict` derives five PR-ready verdicts: `DO NOT MERGE — Verification failed`, `PARTIAL RUN — Filtered to: ...`, `NEEDS YOUR REVIEW — Touches high-impact areas`, `PASS WITH SKIPPED CHECKS — ...`, and `SAFE TO MERGE — Reversible change verified` (or `CHECKS PASSED — Door status not checked` when door status is unrecorded).

5. **One-Way-Door Classifier &amp; CI Workflow (`src/core/doors.ts`, `templates/github/potetobuild-ci.yml`):**
   - `evaluateOneWayDoors` inspects paths and unified diffs (`contentPatterns` / `unverified-content`). Starter `.verify/one-way-doors.yml` protects `knip.json`, `knip.config.*`, dependencies, `.verify/` configs, billing/auth paths, migrations, and destructive SQL patterns.
   - **Pre-install CI guard:** `potetobuild-ci.yml` runs `git diff --quiet "origin/${BASE_REF}...HEAD"` *before* `setup-node` / `npm ci` across `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `.npmrc`, and `.github/workflows/potetobuild-ci.yml`, failing unless the PR carries the `one-way-door-approved` label (so untrusted PRs cannot execute modified install scripts before human approval).
   - **Policy gate:** after `npm ci`, CI reads `origin/${BASE_REF}:.verify/one-way-doors.yml` (falling back to the PR branch's `.verify/one-way-doors.yml` when the base branch has none yet), runs `check-doors --base "origin/${BASE_REF}"`, blocks on exit `2` (`HUMAN_REVIEW_REQUIRED`) without `one-way-door-approved`, and then runs `npm run verify:static`.

6. **Dead-Code (`knip`), Next.js `typecheck`, &amp; Skill Installer (`src/cli/index.ts`, `src/core/skills.ts`):**
   - `init` wires `"check:deadcode": "knip"` into `verify:static` when `knip` is present, and sets `typecheck` to `next typegen && tsc --noEmit` on Next.js 15.5+ repos *only* when `typecheck`/`type-check` is missing (with `tsconfig.json`) or equals plain `tsc --noEmit`; custom scripts and `next` ranges starting below `15.5` are left untouched with a note.
   - `installSkills` validates `disable-model-invocation: true` and zero `hooks` before symlinking skills into `--target claude|antigravity|cursor|all` (30 symlinks across 10 skills).

7. **Workflow Stage Report (`potetobuild status`, `src/core/status.ts`, `src/core/upgrade.ts`):**
   - Split across git fact gathering (`src/cli/index.ts`) and pure classification (`classifyRepoStatus`, `readRepoFileFacts`, `readProofFacts`, `readUpgradeFacts`).

</details>

<details>
<summary><strong>Self-Verification &amp; Manual CLI Init</strong></summary>

`potetobuild` verifies itself with its own static and runtime gates:

```bash
npm run verify
```

This runs `verify:static` (`typecheck`, `build`, `lint`, `check:deadcode`, `check:repo`, `check:boundaries --strict-unused`, `vitest run`) followed by [`scripts/verify-runtime.mjs`](scripts/verify-runtime.mjs), which scaffolds a temporary Next.js-style fixture app, executes 12 red-to-green proofs (headless Chromium, runtime env guard, `--flow` partial-proof gating, upgrade-gap detection, and `init-repo` baseline/GitHub initialization across temp git repos), and writes a Proof Bundle with inline screenshots and a Mermaid flow diagram to `.verify/artifacts/latest/proof.md`.

Preview and scaffold starter config files directly without an agent:

```bash
npx potetobuild init . --stack nextjs --dry-run
npx potetobuild init . --stack nextjs
```

Note: Starter `.verify/feature-map.md`, `.verify/boundaries.json`, and `.verify/runtime.mjs` files are intentionally strict unconfigured templates — tailor them to your repository before running `check-boundaries --strict-unused`, `check-repo`, or `verify:runtime`.

</details>
