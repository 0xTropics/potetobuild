---
name: pb-ratchet
description: Convert any human correction, review catch, or escaped bug into a permanent deterministic check verified red-to-green, and sweep existing copies from the repo. Invoke explicitly after corrections.
disable-model-invocation: true
---

# Ratchet Corrections Into Deterministic Checks

Never respond to a recurring agent mistake by merely adding another bullet to `AGENTS.md`. Encode the lesson where code fails fast automatically.

## Steps

1. **Diagnose the root failure mode:**
   - Identify why the agent made or missed the mistake (ambiguous API, missing boundary rule, missing runtime assertion, or silent fallback).

2. **Choose the highest-leverage check:**
   - Prefer in order: (a) tighten types/APIs so the wrong state is unrepresentable, (b) add a rule to `.verify/boundaries.json` or ESLint, (c) add an invariant or regression test, (d) add a check in `.verify/runtime.mjs` or `.verify/one-way-doors.yml`.
   - Write actionable error messages telling future agents how to fix the root cause (not patch symptoms).

3. **Prove the check fails RED:**
   - Temporarily reintroduce or simulate the broken behavior against the new check and observe it fail red with the exact expected diagnostic or assertion output.

4. **Sweep existing copies and prove GREEN:**
   - Remember that each workaround copy in a repo makes the next agent copy it. Search the codebase for other occurrences of the same anti-pattern and eliminate them.
   - Restore the fix, run `npm run verify:static` (and `npm run check:deadcode` if configured separately) and affected `npm run verify:runtime` checks, and confirm everything passes green.

## What's next
- Run `pb-verify` so a fresh Proof Bundle covers the new check and the sweep, then `pb-grade`.
- If the sweep left comments that excused the old workaround, run `pb-no-comments`.
