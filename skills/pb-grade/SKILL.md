---
name: pb-grade
description: Run an independent cross-model grade via T3 Code delegate_task on a fresh context with zero builder history to catch subtle bugs, tautological tests, and incomplete proof. Invoke explicitly after pb-verify.
disable-model-invocation: true
---

# Independent Cross-Model Grade

The builder never grades its own work. Agents skew positive when judging code and reasoning from their own conversation.

## Steps

1. **Select an independent model family:**
   - Call `orchestrator_capabilities` once per thread (unless already called) to inspect currently enabled providers and models.
   - Pick a strong enabled reasoning model from a **different provider and model family** than the builder session (for example, Anthropic Claude vs Google Gemini vs xAI Grok/OpenAI). Never hardcode stale model versions when `orchestrator_capabilities` shows the active roster.

2. **Dispatch fresh read-only `delegate_task`:**
   - Use `mode: "async"`, `role: "review"`, `isolation: "shared"`.
   - Set reasoning effort to medium in `target.options` unless the user explicitly asks for `high`: `thought_level: "medium"` for Antigravity/Gemini models, `effort: "medium"` for Claude models (for other providers, the matching option `orchestrator_capabilities` lists).
   - Pass ONLY objective artifacts — never pass the builder's explanations or justifications:
     - Repository path and changed file list / git diff range
     - Spec / acceptance criteria
     - Proof Bundle path (`.verify/artifacts/latest/proof.json` and `proof.md`)
     - Instruction: read-only review (do not edit files or spawn subagents). Audit correctness, edge cases, tautological tests that merely mirror code, missing proof artifacts, excuse comments/workarounds, and one-way-door exposure. Return `PASS` or `CHANGES_REQUIRED` with `file:line` findings.

3. **Resolve findings cleanly (2-round cap):**
   - Wait for the completion notification (do not poll `task_status`).
   - The reviewer is read-only and never writes files. Once it finishes, the calling (builder) agent writes `.verify/artifacts/latest/grade.json` with the reviewer's verdict (see What's next); a `PASS` advances `potetobuild status` to `ready-for-pr`.
   - **Cap at 2 rounds max** (1 initial full-diff review + at most 1 re-check; never loop into Round 3+).
   - If Round 1 returns `CHANGES_REQUIRED`, fix real findings at root cause, re-run `pb-verify`, and dispatch at most one brand-new `delegate_task` (never reuse/message the old reviewer thread) when substantial changes were made.
   - **Scope Round 2 strictly to the fix commit diff and confirming Round 1's findings are resolved** — instruct the Round 2 reviewer not to re-audit the entire repo from scratch hunting for new hypothetical edge cases.
   - After Round 2 (or if only minor nits / out-of-scope items remain), stop and report remaining items to the owner instead of launching another reviewer.

## What's next
- Record the reviewer's verdict beside the proof so `potetobuild status` sees it: write `.verify/artifacts/latest/grade.json` as `{"verdict": "PASS", "grader": "<provider/model>"}` (or `"CHANGES_REQUIRED"`).
- `PASS`: ask the owner before pushing and opening the PR; a `HUMAN_REVIEW_REQUIRED` change also needs the `one-way-door-approved` label.
- `CHANGES_REQUIRED` (Round 1): fix real findings, re-run `pb-verify`, then run one scoped Round 2 re-check. If findings remain after Round 2, report them to the owner rather than looping further.
