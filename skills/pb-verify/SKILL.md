---
name: pb-verify
description: Verify a finished feature or bug fix by checking one-way doors, running verify:static and verify:runtime against .verify/feature-map.md, and producing a validated Proof Bundle. Invoke explicitly after implementation.
disable-model-invocation: true
---

# Verify Implementation With Proof

Done means proven. Unit tests and compilation alone do not prove user-facing behavior.

## Steps

1. **Classify doors:**
   - Run `npx potetobuild check-doors` (or `npm run check:doors`).
   - Record whether the diff is `TWO_WAY_DOOR` (exit 0) or `HUMAN_REVIEW_REQUIRED` (exit 2). If exit 2, surface matched rules and blast radius prominently for human sign-off.

2. **Pass the static gate:**
   - Run `npm run verify:static` (typecheck, build, lint, boundary check, repo structure check, and unit/integration tests).
   - Fix root causes of any lint, boundary, or type errors; never silence them with bare suppressions or workaround comments.

3. **Prove behavior at runtime:**
   - Check `.verify/feature-map.md` for all flows touched by the change.
   - Run `npm run verify:runtime` to exercise the real running app (UI via Playwright/browser, CLI via subprocess, API via real HTTP) and check side effects (files written, DB state, DOM state).
   - `--flow <id>` is for fast iteration only. A full unfiltered `npm run verify:runtime` is required before `pb-grade` or a PR; a partial proof leaves the repo at `needs-verify`.
   - Verify no orphan processes or ports remain after teardown.

4. **Validate and report Proof Bundle:**
   - Run `npx potetobuild proof-summary --run-dir .verify/artifacts/latest` (`proof.md` leads with the plain-English verdict, any flagged `doorsReasons`, inline screenshot previews, and an optional Mermaid user-flow diagram).
   - Link `.verify/artifacts/latest/proof.md` and all proof artifacts (screenshots, logs) in your report. Never claim pass without running the checks after the final edit.

## What's next
- Proof passes: run `pb-grade` in this thread for an independent review.
- Proof fails: fix the root cause and re-run `pb-verify`; if the mistake could repeat, run `pb-ratchet`.
