---
name: pb-no-comments
description: Strip stale, narration, and excuse comments from changed files, fix underlying workarounds at root cause, and encode legitimate constraints in code or lint rules. Invoke explicitly as a cleanup pass.
disable-model-invocation: true
---

# Eliminate Liability Comments

Comments rot quickly and agents use prose comments to rationalize quick fixes instead of solving root causes.

## Steps

1. **Inspect comments in scope:**
   - Scan modified files (or run ESLint with `potetobuild/no-excuse-comments` in `strict: true` mode on the target scope).

2. **Classify every comment:**
   - **Delete:** narration comments explaining what obvious code does, stale notes, `TODO`/`FIXME`/`HACK`, and justification comments (`quick fix`, `for now`, `temporary`).
   - **Keep only:** concise public API docstrings (`/** ... */`) and `@constraint:` markers pointing to external requirements we cannot change.

3. **Fix masked workarounds and encode constraints:**
   - Whenever a deleted comment was justifying a shortcut (e.g., an arbitrary `setTimeout`, suppressed lint/type error, or skipped validation), fix the underlying root cause instead of merely removing the comment.
   - If a comment documented a genuine invariant (`do not remove`, protocol requirement), encode it as a test, type, or lint check before deleting the prose.

4. **Re-verify:**
   - Run `npm run verify:static` to ensure lint, boundaries, typecheck, and tests pass cleanly.

## What's next
- Run `pb-verify` to refresh the Proof Bundle for the cleaned files, then `pb-grade` before opening the PR.
- If a deleted comment hid a mistake that could repeat, run `pb-ratchet` to turn it into a check.
