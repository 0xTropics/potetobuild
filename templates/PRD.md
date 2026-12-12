# <Project Name> — Product Requirements

> **How to use with an agent:** Interview the owner in one short Q&A batch until every `<fill ...>` is settled, never invent scope or features the owner didn't approve, and save the finished spec to `docs/PRD.md` with section 10 set to `None — all resolved.` before running `pb-execute`.

## 1. Summary & Goals
- **What it is:** <fill 1–2 sentences describing what the product does and who it is for>
- **Done means:**
  - <fill observable outcome 1>
  - <fill observable outcome 2>
  - <fill observable outcome 3>

## 2. Out of Scope
- <fill features, integrations, roles, or platforms explicitly excluded from v1>
- <fill example: no public signup, no mobile native app, no billing automations>

## 3. Users, Auth & Hosting
- **Users & roles:** <fill single operator / admin + customer roles / public visitors>
- **Auth:** <fill login method, password/session or OAuth/API tokens, timezone if date-sensitive>
- **Host & exposure:** <fill e.g. Vercel, Mac mini under Tailscale Serve, localhost-only, database host>

## 4. Tech Stack & Module Boundaries
- **Stack:** <fill framework, language, DB, CSS, test runner, Playwright, knip>
- **Module layout (feeds `.verify/boundaries.json`):**
  - `src/components/` — <fill client UI only; never imports server, db, or secrets>
  - `src/services/` — <fill business logic; only layer allowed to import `src/db/`>
  - `src/db/` — <fill schema, migrations, queries>
  - `src/domain/` — <fill pure rules & shared types with zero UI/DB imports>

## 5. Data Model & Key Business Rules
- **Core entities:** <fill tables/models and ownership relationships>
- **Hard invariants:** <fill money/rounding, immutability guards, duplicate-write protection, state transitions>
- **Files & external services:** <fill uploads, PDFs, email, webhooks, or "none">

## 6. Core User Flows
List 3–6 primary user journeys. Each flow becomes an entry in `.verify/feature-map.md` and a `--flow <id>` check in `.verify/runtime.mjs`:

1. **`<flow-id-1>` — <Flow Name>**
   - **Reach:** <fill route, controls, and user steps>
   - **Proof:** <fill expected DOM/HTTP/DB state and screenshot/artifact>
2. **`<flow-id-2>` — <Flow Name>**
   - **Reach:** <fill route, controls, and user steps>
   - **Proof:** <fill expected DOM/HTTP/DB state and screenshot/artifact>
3. **`<flow-id-3>` — <Flow Name>**
   - **Reach:** <fill route, controls, and user steps>
   - **Proof:** <fill expected DOM/HTTP/DB state and screenshot/artifact>

## 7. High-Risk Areas (One-Way Doors)
Changes touching these feed `.verify/one-way-doors.yml` and pause CI for `one-way-door-approved`:
- **Schema & data:** <fill e.g. SQL migrations, destructive queries, seed/import scripts>
- **Auth & secrets:** <fill e.g. login, session cookies, API/MCP tokens>
- **Money & irreversible writes:** <fill e.g. Stripe/billing, finalizing invoices, outbound emails>
- **Dependencies & CI/deploy:** `package.json`, lockfile, `.github/workflows/**`, deploy config

## 8. Verification & Test Isolation
- **Local isolation (`assertSafeRuntimeEnv`):** <fill local Postgres/SQLite fixture DB, fake keys, offline browser request blocking>
- **Critical automated checks:** <fill invariant tests, DB guard tests, Playwright E2E flows>

## 9. Build Order (Vertical PR Slices)
Keep every slice small enough to review and runnable end-to-end. Mark slices `[parallel-safe]` only when they touch disjoint files:
1. **Slice 1 — Walking skeleton & `pb-bootstrap`:** minimal runnable app, layer folders, ESLint 9, tests, `.verify/` setup (merges first).
2. **Slice 2 — <Core slice name>:** <fill vertical slice goal + tests + flow checks>
3. **Slice 3 — <Core slice name>:** <fill vertical slice goal + tests + flow checks>
4. **Slice 4 — <Final slice & deploy prep>:** <fill end-to-end polish, cross-machine/runtime checks, deploy steps>

## 10. Open Questions
- None — all resolved.
