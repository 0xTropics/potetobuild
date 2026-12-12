---
name: pb-fix
description: Triage a bug description, screenshot, error log, or task list on an existing (brownfield) repo into reproduced, verified, and independently graded PRs, fanning out across worktrees only where files do not overlap. Invoke explicitly to fix a bug or work through a batch of bugs and small features.
disable-model-invocation: true
---

# Fix Bugs and Task Batches With Proof

Every item is reproduced before it is fixed and proven after. Nothing merges or deploys without the owner.

## Steps

1. **Check readiness and isolation:**
   - Run `npx potetobuild status --json`. If the stage is `needs-bootstrap`, warn the owner and offer `pb-bootstrap` first rather than shipping unverified changes.
   - Older setups: if `status` fails as an unknown command (pre-`v0.3.0`) or reports `upgradeWarning` / `facts.upgrade.needsUpgrade`, surface the current `potetobuild` version and the gaps upfront. Ask the owner whether to run `pb-upgrade` in its own quick PR first (recommended) or skip the upgrade and go straight to the fix. Never silently mix a `potetobuild` upgrade into a bug-fix or feature PR.
   - If the owner skips upgrading a pre-`v0.4.0` repo, inspect `.verify/runtime.mjs` manually for local DB/env isolation (no live keys, no hosted backends), and verify with a full unfiltered `npm run verify:runtime` (no `--flow`, which older harnesses do not support).
   - Confirm the runtime is local/test only: `.verify/runtime.mjs` calls `assertSafeRuntimeEnv()` and points at a fixture or local DB.
   - Never test against production client databases, live Stripe keys, or hosted MCPs without first confirming the project matches this repo.

2. **Triage and locate:**
   - Take any mix of bug text, screenshots, error logs, or a multi-item bug/feature list, and split it into separate items.
   - Inspect `.verify/feature-map.md`, `AGENTS.md`, and the code to pinpoint the exact files for each item.
   - Check those files against `.verify/one-way-doors.yml` and note which items hit a one-way door.

3. **Clarify once upfront:**
   - Batch ALL clarifying questions in one ask before editing: repro expectations, client scope, UX/copy choices.
   - Never infer scope changes. The owner decides scope; an unanswered gap stays an open question.

4. **Fan out without conflicts:**
   - Group independent items that touch disjoint files into parallel worktrees off `origin/<default>` (`t3_thread_launch` with a worktree, or `delegate_task` with `isolation: "worktree"`; call `orchestrator_capabilities` once first).
   - Combine or serialize items that overlap or share a layout on one branch. Never edit directly on `main`/`master`.
   - Track items, branches, PR URLs, and status in gitignored `.verify/artifacts/fix-batch.json`. Never commit `.verify/artifacts/`.

5. **Reproduce RED, fix, ratchet, verify, grade (each item):**
   - **RED first:** every bug gets a failing test or Playwright repro before any fix, plus a "before" screenshot for UI bugs. A feature item gets a failing test for the new behavior.
   - **Fix:** make a surgical root-cause change. No workaround comments and no unrelated cleanup.
   - **Ratchet:** run `pb-ratchet` to lock in a permanent check and sweep other copies of the same mistake.
   - **Verify:** if the flow was uncovered, add it to `.verify/feature-map.md` and `.verify/runtime.mjs`. Iterate with `npm run verify:runtime -- --flow <id>`, then finish with a full unfiltered `pb-verify` that records before/after screenshots.
   - **Grade:** run a fresh cross-model `pb-grade` (2-round cap). The reviewer is read-only, so once it finishes the calling (builder) agent writes `.verify/artifacts/latest/grade.json` with its verdict; a `PASS` advances `status` to `ready-for-pr`.

6. **Report one consolidated PR review:**
   - Open the PR(s) with `pull_request_create` (plain message, no `Co-Authored-By` or AI attribution).
   - Never merge without the owner's approval, and never deploy unasked.
   - Return one concise summary table with a row per PR: PR URL, `proof.md` verdict and screenshots, `pb-grade` verdict, one-way-door flag, CI status.

## What's next
- The owner reviews the summary table and approves each PR. A `HUMAN_REVIEW_REQUIRED` PR also needs the `one-way-door-approved` label.
- After a merge, remove the merged worktree and branch and pull the default branch.
- Items left open in `.verify/artifacts/fix-batch.json`: invoke `pb-fix` again to continue the batch.
