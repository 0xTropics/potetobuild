# potetobuild Feature Map

## Feature: Scaffold Repo Environment (`init`)
- **Reach:** Run `node dist/cli/index.js init <dir> --stack nextjs`
- **Proof:** Creates `.verify/boundaries.json`, `.verify/one-way-doors.yml`, `.verify/feature-map.md`, `.verify/runtime.mjs`, `.github/` templates, `eslint.potetobuild.mjs`, `AGENTS.md`, and `CLAUDE.md` such that `check-repo` exits 0.

## Feature: Directional Module Boundary Gate (`check-boundaries` and ESLint plugin)
- **Reach:** Run `node dist/cli/index.js check-boundaries <dir>` or `npx eslint` with `potetobuild/eslint`
- **Proof:** Exits non-zero with `file:line` and actionable root-cause message on cross-boundary imports (including `import type`), raw timers, or excuse comments; exits 0 after fixing at root cause.

## Feature: One-Way Door Classifier (`check-doors`)
- **Reach:** Run `node dist/cli/index.js check-doors --files <csv>` or `--base <ref>`
- **Proof:** Exits 0 (`TWO_WAY_DOOR`) on safe reversible files and exits 2 (`HUMAN_REVIEW_REQUIRED`) when migration, destructive SQL, billing, or CI paths match `.verify/one-way-doors.yml`.

## Feature: Repo Structure Validator (`check-repo`)
- **Reach:** Run `node dist/cli/index.js check-repo <dir>`
- **Proof:** Enforces `AGENTS.md <= 120` lines, valid `.verify/feature-map.md` without placeholders, valid `.verify/one-way-doors.yml`, valid opt-in skills (`disable-model-invocation: true`, zero hooks), and `verify:static` / `verify:runtime` scripts.

## Feature: Runtime Harness and Proof Bundle (`verify:runtime` and `proof-summary`)
- **Reach:** Run `npm run verify:runtime` followed by `node dist/cli/index.js proof-summary --run-dir .verify/artifacts/latest`
- **Proof:** Executes 7 red-to-green mutation proofs against a live fixture HTTP app in headless Chromium, tears down spawned processes, and writes non-empty `proof.json`, `proof.md`, and PNG screenshots in `.verify/artifacts/latest/`.

## Feature: Opt-In T3 Skill Installer (`install-skills`)
- **Reach:** Run `node dist/cli/index.js install-skills --target all --home <dir>` and `--uninstall`
- **Proof:** Creates valid symlinks for all 5 skills in `.claude/skills`, `.gemini/config/skills`, and `.cursor/skills` without touching unrelated skills, and cleanly removes only its own symlinks on `--uninstall`.
