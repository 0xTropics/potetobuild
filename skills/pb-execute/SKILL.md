---
name: pb-execute
description: Execute a greenfield PRD or spec autonomously as ordered, verified PR slices built in isolated worktree threads, stopping only for owner decisions. Invoke explicitly when you want a PRD built hands-off across slices.
disable-model-invocation: true
---

# Execute a PRD Across Verified Slices

Orchestrate the build from this thread; workers write the code in their own worktrees. Every slice lands as its own PR with proof, an independent grade, and the owner's approval before merge.

## Steps

1. **Orient and inspect:**
   - Run `npx potetobuild status --json`, then read the target spec (`docs/PRD.md`, `docs/spec.md`, or the path the owner gave) and `AGENTS.md`.
   - Call `orchestrator_capabilities` once per thread (and `t3_environment_links` when the build targets another machine).
   - If `.verify/artifacts/orchestrator-plan.json` already exists, resume from it instead of re-planning.
   - On an already-bootstrapped repo, if `status` fails as an unknown command (pre-`v0.3.0`) or reports `upgradeWarning` / `facts.upgrade.needsUpgrade`, include it in Step 2's upfront question batch and offer `pb-upgrade` as its own standalone PR first.

2. **Ask one upfront question batch:**
   - If product goals, stack, billing/auth rules, or edge cases are missing or ambiguous in the spec, ask ALL clarifying questions in one concise batch before any code is written.
   - Never infer scope changes. The owner decides scope; an unanswered gap stays an open question.

3. **Slice and track:**
   - Break the build into ordered vertical PR slices. Each one is small enough to review and leaves the app runnable.
   - When the stage is `empty-repo`, `spec-only`, or `needs-bootstrap`, slice 1 is a minimal runnable skeleton plus `pb-bootstrap`. Nothing else starts until it merges.
   - Save resumable run state (slices, order, dependencies, branch, PR URL, status, fix rounds) in gitignored `.verify/artifacts/orchestrator-plan.json`. Never commit `.verify/artifacts/`.

4. **Execute in worktree threads:**
   - Dispatch each slice to an isolated worktree off `origin/<default>` (`t3_thread_launch` with a worktree, or `delegate_task` with `isolation: "worktree"`). Never edit directly on `main`/`master`.
   - Run slices in parallel ONLY when they touch disjoint files/modules. Serialize dependent slices, starting each from the updated default branch after its dependency merges.
   - Each worker builds test-first (failing test, then code) and iterates with `npm run verify:runtime -- --flow <id>`, then finishes with a full unfiltered `pb-verify`. A `--flow` proof is partial and never counts as done.
   - The orchestrator then runs a fresh cross-model `pb-grade` (2-round cap) on the slice and writes `grade.json` beside that slice's proof.

5. **Open the PR and watch CI:**
   - Open the PR with `pull_request_create` (plain message, no `Co-Authored-By` or AI attribution). While the PR tool is available, do not fall back to shell `git push` prompts.
   - Monitor CI with `watch_pull_request`, or fall back to the REST check-runs endpoint (`gh api repos/{owner}/{repo}/commits/<sha>/check-runs`). Never use shell sleep loops.

6. **Stop and ping the owner only for:**
   - (a) an ambiguity or missing requirement, upfront or mid-run;
   - (b) a `HUMAN_REVIEW_REQUIRED` one-way-door review and the `one-way-door-approved` label;
   - (c) PR review and merge approval, showing the `proof.md` verdict and screenshots, the `pb-grade` verdict, and CI status;
   - (d) deploys or any other change on a hosted service;
   - (e) a slice still failing after 2 fix rounds.
   - Never merge without the owner's approval. For everything else, keep going without check-ins.
   - After a merge, remove the merged worktree and branch, pull the default branch, update the plan file, and advance to the next slice.

## What's next
- Stopped mid-run: invoke `pb-execute` again; it resumes from `.verify/artifacts/orchestrator-plan.json`.
- All slices merged: run `pb-guide` (or `potetobuild status`) to confirm nothing is left over. Deploying stays the owner's call.
- Bugs or follow-up changes on the built app: run `pb-fix`.
