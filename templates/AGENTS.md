# Repository Guide

## Verification Commands
- `npm run verify:static`: typecheck, build, lint, boundary check, repo check, and unit tests.
- `npm run verify:runtime`: launch real app, drive affected flows in `.verify/feature-map.md`, save proof artifacts.
- `npx potetobuild check-doors`: classify diff as `TWO_WAY_DOOR` or `HUMAN_REVIEW_REQUIRED`.

## Architecture & Boundaries
- Directory boundaries are enforced mechanically in `.verify/boundaries.json` and ESLint. Fix boundary violations at the root cause by extracting shared contracts rather than suppressing lint rules.
- Feature flows and concrete proof definitions live in `.verify/feature-map.md`.
- Irreversible paths and operations live in `.verify/one-way-doors.yml`.

## Stage Workflow (Opt-In)
1. Implement against clear spec and proof criteria.
2. Run `pb-verify` (`verify:static` + `verify:runtime` + `check-doors`).
3. Run `pb-grade` in a fresh cross-model T3 Code `delegate_task` session.
4. Run `pb-ratchet` after any correction or escaped bug so it fails red deterministically in the future.
