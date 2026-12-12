---
name: pb-upgrade
description: Safely upgrade an existing potetobuild-bootstrapped repo to the latest (or a requested) potetobuild version in its own standalone PR, closing only the reported gaps without overwriting custom boundary rules, one-way doors, or feature-map flows. Invoke explicitly when a repo runs an older potetobuild or its status reports upgrade gaps.
disable-model-invocation: true
---

# Upgrade potetobuild Without Losing Custom Config

An upgrade changes dependencies, the runtime script, and CI, so it ships alone, patches only what is missing, and never merges without the owner.

## Steps

1. **Inspect current state:**
   - Read `package.json` for the installed `potetobuild` version or tag, then run `npx potetobuild status --json`. `Unknown command 'status'` means the install is pre-`v0.3.0`.
   - Identify the target version: the one the owner requested, otherwise the latest tag on `0xTropics/potetobuild` (`git ls-remote --tags --sort=-v:refname https://github.com/0xTropics/potetobuild`).
   - If the `.verify/` config is missing completely, stop and tell the owner to run `pb-bootstrap` instead.
   - If the repo is already on the target version with no gaps, say so and stop.

2. **Start a clean standalone branch:**
   - Create a dedicated branch or worktree off `origin/<default>`, for example `chore/potetobuild-upgrade-v<version>`. Never edit directly on `main`/`master`.
   - Never mix a `potetobuild` upgrade into a client bug-fix or feature PR. The upgrade gets its own PR, and other work starts from the default branch after it merges.

3. **Bump the dependency and audit gaps:**
   - Install the target tag: `npm install -D github:0xTropics/potetobuild#<tag>`.
   - Run the newly installed `npx potetobuild status --json` and read `facts.upgrade.gaps` (each gap has an `id` and `message`).
   - If that `status --json` output has no `facts.upgrade` (an older local install still resolves), read the `potetobuild` version in `package.json` and `node_modules/potetobuild/package.json` directly and confirm the bump landed before patching.
   - Run `npx potetobuild init --dry-run` to see template differences without overwriting files. Never run `init --force` here.

4. **Apply surgical patches (preserve custom config):**
   - Close ONLY the reported gaps:
     - `.verify/runtime.mjs`: call `assertSafeRuntimeEnv()`, `parseRuntimeArgs()`, and `selectRuntimeFlows()`, and exit for `--list-flows`, all ABOVE `createProofRun()`, so a guard failure, a bad `--flow <id>`, or `--list-flows` writes 0 artifacts; a filtered run passes `filteredFlows` to `finalize(...)`. Pass the repo's own DB and backend URL keys as `assertSafeRuntimeEnv(process.env, { dbUrlKeys, backendUrlKeys })` (for example `["ANALYTICS_DB"]` and `["MY_API_URL"]`). The guard inspects `process.env` only: if the checkout has production `.env*` files that the app or framework loads on its own, also set offline overrides for those keys in the spawned process env, or stop the run while a production `.env*` file is present.
     - `package.json`: on Next.js 15.5+, prefix the `typecheck` script with `next typegen &&` if it is missing.
     - `.github/workflows/potetobuild-ci.yml`: add the pre-install door guard step if it is missing.
   - Preserve every existing boundary rule, one-way-door rule, `.verify/feature-map.md` flow, allowlisted timer, and runtime check. Edit files in place; never replace them with a template.
   - Never infer scope changes. Anything the new version offers beyond the reported gaps stays an open question for the owner.

5. **Verify, grade, and open the PR:**
   - Run a full unfiltered `pb-verify`. Every flow that passed before the upgrade must still pass.
   - Run a fresh cross-model `pb-grade` (2-round cap). The reviewer is read-only, so once it finishes the calling (builder) agent writes `.verify/artifacts/latest/grade.json` with its verdict; a `PASS` advances `status` to `ready-for-pr`.
   - Open a standalone PR with `pull_request_create` (plain message, no `Co-Authored-By` or AI attribution). Never merge without the owner's approval.
   - Clearly flag in the PR that it touches one-way doors (`package.json`, lockfile, `.verify/runtime.mjs`, and/or CI) and needs the `one-way-door-approved` label.

## What's next
- The owner reviews the upgrade PR, adds the `one-way-door-approved` label, and approves the merge.
- After it merges, remove the upgrade branch or worktree and pull the default branch. To sync a live-running production checkout, use `npm install --no-audit --no-fund` instead of `npm ci`, which deletes `node_modules` under the running app first.
- Then start the waiting bug fix or feature in a fresh thread (`pb-fix` or `pb-execute`). Run `pb-guide` to confirm no upgrade gaps remain.
