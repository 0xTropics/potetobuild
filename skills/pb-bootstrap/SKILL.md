---
name: pb-bootstrap
description: One-time per-repo environment setup for potetobuild (static gate, boundaries, one-way doors, feature map, and runnable runtime verification). Invoke explicitly when setting up a repo before feature/PR automation.
disable-model-invocation: true
---

# Bootstrap Repo Verification Environment

Set up Layers 1-3 of the trust pyramid in the target repository before trusting agent-driven PRs. Do not leave unexecuted verification scripts or placeholder maps behind.

## Steps

1. **Interview the repo (read-only):**
   - Inspect `package.json`, framework configs (`next.config.*`, `tsconfig.json`, `eslint.config.*`), test setup, directory structure, and irreversible paths (DB migrations, auth, billing/Stripe, deploy workflows, outbound emails/webhooks).
   - Identify the top 3-5 user-facing features and how a real user reaches and verifies each one.

2. **Scaffold deterministic config:**
   - Run `potetobuild init --stack <nextjs|node|generic>` (or write/update `.verify/boundaries.json`, `.verify/one-way-doors.yml`, `.verify/feature-map.md`, `.verify/runtime.mjs`, `.github/pull_request_template.md`, and `.github/workflows/potetobuild-ci.yml` to match repo conventions).
   - Keep `AGENTS.md` lean (`<= 120` lines) with exact commands, boundaries, and pointers; create `CLAUDE.md` with `@AGENTS.md`.
   - Wire `potetobuild/eslint` (`no-cross-boundary-imports`, `no-footguns`, `no-excuse-comments`) into `eslint.config.*`; allowlist justified pre-existing product/UI timers in `allowTimersInFiles` while keeping `banTimers: true` on new files.
   - When `knip` is appropriate for the repo, configure `knip.json` + `"check:deadcode": "knip"` so unused files and exports fail in `verify:static`.
   - On Next.js, make the `typecheck` script `next typegen && tsc --noEmit` (prefix a custom script with `next typegen &&` instead of replacing it) so fresh CI checkouts regenerate the gitignored `next-env.d.ts` and static asset imports still typecheck.

3. **Author concrete verification:**
   - Replace `<fill ...>` placeholders in `.verify/feature-map.md` with real features (`**Reach:**` and `**Proof:**`) so `check-repo` passes.
   - Implement `.verify/runtime.mjs` using `potetobuild/verify` helpers (`startManagedProcess`, `waitForHttpReady`, `stopManagedProcess`, `createProofRun`), keeping local runs offline-isolated (fake/local DB URLs and non-localhost browser request blocking), replacing `starter-unconfigured` with real PASS/FAIL checks (plus `SKIPPED` with an explicit reason only for env-gated suites when a local prerequisite like Docker or hosted secrets is absent), recording screenshot artifacts, `doorsReasons`, and an optional Mermaid `flowDiagram` on `finalize(...)`, and always tearing down spawned processes in `finally`.
   - Inside `.verify/runtime.mjs`, call `assertSafeRuntimeEnv()` (the production-isolation guard), `parseRuntimeArgs()`, and `selectRuntimeFlows()`, and exit for `--list-flows`, all ABOVE `createProofRun()`, so a guard failure, a bad `--flow <id>`, or `--list-flows` writes 0 artifacts. Pass the repo's own DB and backend URL keys as `assertSafeRuntimeEnv(process.env, { dbUrlKeys, backendUrlKeys })` (for example `["ANALYTICS_DB"]` and `["MY_API_URL"]`). The guard inspects `process.env` only: if the checkout has production `.env*` files that the app or framework loads on its own, also set offline overrides for those keys in the spawned process env, or stop the run while a production `.env*` file is present.
   - Wire `verify:static` and `verify:runtime` scripts into `package.json`.

4. **Execute end-to-end before finishing:**
   - Run `npm run verify:static` and `npm run verify:runtime`.
   - Run `potetobuild proof-summary --run-dir .verify/artifacts/latest` and confirm `proof.md` and every referenced artifact exist and are non-empty.

## What's next
- Commit the setup on its branch and open the bootstrap PR (ask before pushing). It is flagged `HUMAN_REVIEW_REQUIRED`, so the owner adds `one-way-door-approved` after reviewing.
- After it merges, start each task in a fresh thread and branch. Run `pb-guide` (or `potetobuild status`) any time to see the next step.
