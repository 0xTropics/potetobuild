---
name: pb-guide
description: Explain in plain English where a repo stands in the potetobuild workflow, name the single next step and whether to stay in this thread or open a fresh one, and draft the prompt for the next thread. Invoke explicitly whenever you are unsure what to do next.
disable-model-invocation: true
---

# Guide: Where Am I and What Is Next

Read the repo state; do not guess it. This skill only explains and drafts. It does not change the repo.

## Steps

1. **Get the deterministic status:**
   - Run `npx potetobuild status --json` (add `--base <ref>` when the PR targets a branch other than the default).
   - If `potetobuild` is not installed in this repo yet, inspect directly instead: `git status --short --branch`, `git log --oneline -5`, and whether `docs/PRD.md` (or `docs/spec.md`), `package.json`, `.verify/`, and `.verify/artifacts/latest/proof.md` exist.

2. **Explain where the repo stands in plain English:**
   - Name the stage (`empty-repo`, `spec-only`, `needs-bootstrap`, `ready-for-task`, `needs-verify`, `needs-grade`, `ready-for-pr`, or `merged-cleanup`) and the 2-4 signals that put it there. Explain any term the owner may not know in one line.
   - If `doorWarning` is set (`HUMAN_REVIEW_REQUIRED`), lead with it: which files are flagged, and that a human must review them and add the `one-way-door-approved` PR label before merge.
   - If `upgradeWarning` is set (or `status` fails as an unknown command on a repo that has `.verify/`, meaning a pre-`v0.3.0` install), name the missing upgrade pieces and recommend running `pb-upgrade` as its own quick PR before starting the next task.

3. **State the single next step and where to do it:**
   - Give exactly one next step (from `nextStep`), not a menu.
   - Say whether to stay in the current thread or open a fresh thread and branch (from `thread`), and why.
   - If the owner wants hands-off orchestration instead of manual next-step prompts, name the opt-in multi-thread skills for them to invoke: `pb-execute` (autonomous PRD execution) and `pb-fix` (autonomous bug/screenshot/feature batches).

4. **Draft the prompt for the next thread:**
   - When the next step belongs in a fresh thread, write a copy-paste prompt tailored to this repo: the goal from `docs/PRD.md` (or the spec that exists), the branch to create, the skill to run (`pb-bootstrap`, `pb-verify`, `pb-grade`), and the acceptance checks from `.verify/feature-map.md`.
   - Quote real file paths and flow names from the repo. Never invent requirements the spec does not contain; list gaps as open questions for the owner.

5. **Ask before git or PR mutations:**
   - Always ask before committing, pushing, creating or deleting branches or worktrees, opening or merging PRs, or adding labels. Offer the exact commands and wait for a yes.
