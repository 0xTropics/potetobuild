---
name: pb-init
description: Initialize a brand-new repository baseline (.gitignore, starter AGENTS.md, CLAUDE.md, git main, private GitHub repo, and one-way-door-approved label) right before you start building. Invoke explicitly on a fresh repo.
disable-model-invocation: true
---

# Initialize New Repository Baseline

Prepare a fresh repository so it is ready to start building with `potetobuild`. Do not pick a tech stack, scaffold app code, add project MCPs/plugins, or run `pb-bootstrap` yet.

## Steps

1. **Check environment and `pb-*` skill links:**
   - Check which machine this is (`uname`, `hostname`) and locate the `potetobuild` CLI: use `potetobuild` if it is on `PATH`, otherwise fall back to `node <potetobuild-checkout>/dist/cli/index.js`.
   - Verify all `pb-*` skill symlinks exist and resolve cleanly in `~/.claude/skills`, `~/.gemini/config/skills`, and `~/.cursor/skills`. If any are missing or broken, run `<potetobuild> install-skills --target all`. Do not copy skills into this repo.

2. **Run `potetobuild init-repo`:**
   - Run `<potetobuild> init-repo . --json` (pass `--no-github` only if the owner explicitly asked to stay local-only).
   - This deterministically merges `.gitignore`, creates starter `AGENTS.md` and `CLAUDE.md` (skipping existing ones unless `--force`), initializes `main`, commits the baseline with no `Co-Authored-By` or AI attribution, creates the private GitHub repo via `gh` (or pushes `origin` if already set), and ensures the `one-way-door-approved` label exists.

3. **Confirm ready state and stop:**
   - Confirm `git status` is clean on `main` synced with `origin/main`.
   - Report the GitHub repo URL, created or updated files, `one-way-door-approved` label status, and `pb-*` skill link check, then stop and wait for what to build next.

## What's next
- If you are building from a spec, create `docs/PRD.md` (from `templates/PRD.md`), commit and push it to `main`, then run `pb-execute`.
- If you are building without a full PRD, scaffold a minimal runnable skeleton on a branch, install `potetobuild`, and run `pb-bootstrap`.
