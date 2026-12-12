# potetobuild

Deterministic verification environment, ESLint boundary/footgun rules, one-way-door PR gate, and opt-in T3 Code workflow skills.

## Commands
- `npm run typecheck`: run strict TypeScript checking across `src/` and `tests/`.
- `npm run build`: compile `src/` into `dist/`.
- `npm run lint`: run ESLint with potetobuild's own boundary, footgun, and comment rules.
- `npm run check:deadcode`: run `knip` to catch unused files, exports, and dependencies.
- `npm run verify:static`: run `typecheck`, `build`, `lint`, `check:deadcode`, `check:repo`, `check:boundaries`, and Vitest unit tests.
- `npm run verify:runtime`: launch isolated fixture web app, run all 10 red-to-green proofs (including headless Chromium, the env guard, and `--flow` partial gating), and save Proof Bundle under `.verify/artifacts/latest/`.
- `npm run verify`: run `verify:static` followed by `verify:runtime`.
- `node dist/cli/index.js status`: report this repo's workflow stage and the single next step (`--json` for agents).

## Architecture & Boundaries
- `src/core/`: pure config parsers, boundary/door/feature-map/skill/proof evaluators, the runtime env guard (`env-guard.ts`: `checkRuntimeEnv`/`assertSafeRuntimeEnv` reject live payment keys and non-local DB/backend URLs without echoing values), and the `status` stage classifier (`status.ts`; a proof with `filteredFlows` is `partial` and stays at `needs-verify`; git facts are gathered in `src/cli/`). Must never import `src/cli/`, `src/verify/`, or `src/eslint/`.
- `src/eslint/`: ESLint 9 flat plugin reusing `src/core/boundaries.ts`. Must never import `src/cli/` or `src/verify/`.
- `src/verify/`: managed process group spawning, HTTP readiness polling, `--flow` helpers (`parseRuntimeArgs`, `selectRuntimeFlows`), and proof bundle runner (records the work-tree fingerprint `status` checks; `finalize({ filteredFlows })` renders a `PARTIAL RUN` verdict). Re-exports the env guard. Must never import `src/cli/`.
- `src/cli/`: thin CLI wrapper (`init`, `check-doors`, `check-boundaries`, `check-repo`, `proof-summary`, `status`, `install-skills`).
- `.verify/feature-map.md`: user-facing feature catalog and proof assertions.
- `.verify/one-way-doors.yml`: high-blast-radius paths requiring human sign-off.
- `skills/`: 8 opt-in T3 Code skills (`pb-bootstrap`, `pb-verify`, `pb-grade`, `pb-ratchet`, `pb-no-comments`, `pb-guide`, `pb-execute`, `pb-fix`), all strictly `disable-model-invocation: true` with zero hooks; every skill except `pb-guide` ends with a short "What's next" handoff. `pb-execute` (greenfield PRD) and `pb-fix` (brownfield bugs/tasks) orchestrate worktree slices through full unfiltered `pb-verify` and `pb-grade`, and never merge without the owner.
