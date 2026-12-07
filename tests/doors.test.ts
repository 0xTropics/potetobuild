import { describe, expect, it } from "vitest";
import { evaluateOneWayDoors, parseOneWayDoorsConfig } from "../src/core/doors.js";

describe("one-way doors", () => {
  const sampleYaml = `
version: 1
rules:
  - id: migrations
    description: Database schema migrations cannot be trivially reversed
    paths:
      - "supabase/migrations/**"
      - "prisma/migrations/**"
    action: require_human_review
  - id: destructive-sql
    description: Destructive SQL statements require human approval
    paths:
      - "**/*.sql"
      - "src/**/*.ts"
    contentPatterns:
      - "DROP\\\\s+TABLE"
      - "TRUNCATE\\\\s+TABLE"
    action: require_human_review
`;

  it("classifies benign UI changes as TWO_WAY_DOOR", () => {
    const config = parseOneWayDoorsConfig(sampleYaml);
    const result = evaluateOneWayDoors(config, ["src/components/Cart.tsx", "tests/cart.test.ts"]);
    expect(result.classification).toBe("TWO_WAY_DOOR");
    expect(result.matches).toHaveLength(0);
    expect(result.checkedFiles).toBe(2);
  });

  it("flags path-based one-way doors even without diff text", () => {
    const config = parseOneWayDoorsConfig(sampleYaml);
    const result = evaluateOneWayDoors(config, ["prisma/migrations/migration_lock.toml"]);
    expect(result.classification).toBe("HUMAN_REVIEW_REQUIRED");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]?.ruleId).toBe("migrations");
    expect(result.matches[0]?.matchedBy).toBe("path");
  });

  it("matches contentPatterns case-insensitively and inspects removed SQL comments inside hunks", () => {
    const config = parseOneWayDoorsConfig(sampleYaml);
    const cleanDiff = {
      "src/db/query.ts": [
        "--- a/src/db/query.ts",
        "+++ b/src/db/query.ts",
        "@@ -1,2 +1,2 @@",
        " // context mentions DROP TABLE safely",
        "+const rows = await db.select();",
      ].join("\n"),
    };
    expect(evaluateOneWayDoors(config, ["src/db/query.ts"], cleanDiff).classification).toBe("TWO_WAY_DOOR");

    const lowerCaseAndCommentDiff = {
      "queries/cleanup.sql": [
        "--- a/queries/cleanup.sql",
        "+++ b/queries/cleanup.sql",
        "@@ -1,2 +1,2 @@",
        "--- drop table old_cache;",
        "+SELECT 1;",
      ].join("\n"),
    };
    const res = evaluateOneWayDoors(config, ["queries/cleanup.sql"], lowerCaseAndCommentDiff);
    expect(res.classification).toBe("HUMAN_REVIEW_REQUIRED");
    expect(res.matches[0]?.ruleId).toBe("destructive-sql");
    expect(res.matches[0]?.matchedBy).toBe("content");
  });

  it("fails closed when a file matches a contentPatterns rule path but diff text is unavailable", () => {
    const config = parseOneWayDoorsConfig(sampleYaml);
    const res = evaluateOneWayDoors(config, ["src/db/query.ts"]);
    expect(res.classification).toBe("HUMAN_REVIEW_REQUIRED");
    expect(res.matches[0]?.ruleId).toBe("destructive-sql");
    expect(res.matches[0]?.matchedBy).toBe("unverified-content");
  });

  it("rejects malformed yaml or invalid regex patterns", () => {
    expect(() => parseOneWayDoorsConfig("version: 2\nrules: []")).toThrow();
    expect(() =>
      parseOneWayDoorsConfig(`
version: 1
rules:
  - id: bad-regex
    description: broken
    paths: ["**"]
    contentPatterns: ["[unclosed"]
    action: require_human_review
`)
    ).toThrow(/regex/i);
  });

  it("matches Next.js route-group paths, multi-line hunk overlaps, raw files, and caseSensitive rules", () => {
    const nextConfig = parseOneWayDoorsConfig(`
version: 1
rules:
  - id: auth-route-group
    description: Auth route group changes require review
    paths:
      - "src/app/(auth)/[slug]/**"
    action: require_human_review
  - id: exercise-deletes
    description: Direct exercise deletes require review
    paths:
      - "src/**/*.ts"
    contentPatterns:
      - "\\\\.from\\\\(\\"exercises\\"\\\\)[\\\\s\\\\S]*?\\\\.delete\\\\("
    action: require_human_review
  - id: truncate-sql
    description: Destructive SQL requires review
    paths:
      - "**/*.sql"
      - "src/**/*.tsx"
    contentPatterns:
      - "(?<![\\\\w-])DROP\\\\s+TABLE(?![\\\\w-])"
      - "(?<![\\\\w-])TRUNCATE\\\\s+TABLE(?![\\\\w-])"
    action: require_human_review
  - id: uppercase-only
    description: Exact uppercase sentinel check
    paths:
      - "ops/**/*.sql"
    contentPatterns:
      - "FORCE_RESET"
    caseSensitive: true
    action: require_human_review
`);

    expect(evaluateOneWayDoors(nextConfig, ["src/app/(auth)/[slug]/page.tsx"]).matches[0]?.ruleId).toBe(
      "auth-route-group"
    );

    const multiLineHunkDiff = {
      "src/server/exercises.ts": [
        "--- a/src/server/exercises.ts",
        "+++ b/src/server/exercises.ts",
        "@@ -10,2 +10,3 @@",
        ' await supabase',
        '   .from("exercises")',
        '+  .delete()',
        '   .eq("id", id);',
      ].join("\n"),
    };
    const multiRes = evaluateOneWayDoors(nextConfig, ["src/server/exercises.ts"], multiLineHunkDiff);
    expect(multiRes.classification).toBe("HUMAN_REVIEW_REQUIRED");
    expect(multiRes.matches[0]?.ruleId).toBe("exercise-deletes");

    const tailwindDiff = {
      "src/components/Table.tsx": [
        "--- a/src/components/Table.tsx",
        "+++ b/src/components/Table.tsx",
        "@@ -1,1 +1,2 @@",
        " export function Row() {",
        '+  return <div className="truncate table-cell">Hi</div>;',
        " }",
      ].join("\n"),
    };
    expect(evaluateOneWayDoors(nextConfig, ["src/components/Table.tsx"], tailwindDiff).classification).toBe(
      "TWO_WAY_DOOR"
    );

    const rawMultiLine = evaluateOneWayDoors(nextConfig, ["src/server/new.ts"], {
      "src/server/new.ts": {
        kind: "raw",
        content: 'supabase\n  .from("exercises")\n  .delete()\n',
      },
    });
    expect(rawMultiLine.classification).toBe("HUMAN_REVIEW_REQUIRED");
    expect(rawMultiLine.matches[0]?.ruleId).toBe("exercise-deletes");

    expect(
      evaluateOneWayDoors(nextConfig, ["ops/clean.sql"], {
        "ops/clean.sql": { kind: "raw", content: "-- force_reset only lowercase\nSELECT 1;\n" },
      }).classification
    ).toBe("TWO_WAY_DOOR");
    expect(
      evaluateOneWayDoors(nextConfig, ["ops/reset.sql"], {
        "ops/reset.sql": { kind: "raw", content: "SELECT FORCE_RESET;\n" },
      }).classification
    ).toBe("HUMAN_REVIEW_REQUIRED");
  });

  it("distinguishes SQL-in-code from lowercase Tailwind utility classes and ignores unchanged hunk context", () => {
    const starterCodeSqlConfig = parseOneWayDoorsConfig(`
version: 1
rules:
  - id: destructive-sql-in-code
    description: Destructive SQL queries in source code require human approval
    paths:
      - "src/**/*.{ts,tsx,js,mjs}"
    caseSensitive: true
    contentPatterns:
      - '(?<![\\w-])DROP\\s+TABLE(?:\\s+[Ii][Ff]\\s+[Ee][Xx][Ii][Ss][Tt][Ss])?\\s+["''\`\\[]?[A-Za-z_][\\w$.-]*'
      - '(?<![\\w-])TRUNCATE(?:\\s+[Tt][Aa][Bb][Ll][Ee])?\\s+["''\`\\[]?[A-Za-z_][\\w$.-]*'
    action: require_human_review
`);

    const tailwindOnlyDiff = {
      "src/components/Table.tsx": [
        "--- a/src/components/Table.tsx",
        "+++ b/src/components/Table.tsx",
        "@@ -1,1 +1,2 @@",
        " export function Cell() {",
        '+  return <span className="truncate table w-full">Cell</span>;',
        " }",
      ].join("\n"),
    };
    expect(evaluateOneWayDoors(starterCodeSqlConfig, ["src/components/Table.tsx"], tailwindOnlyDiff).classification).toBe(
      "TWO_WAY_DOOR"
    );

    const dropUsersDiff = {
      "src/db/reset.ts": [
        "--- a/src/db/reset.ts",
        "+++ b/src/db/reset.ts",
        "@@ -1,1 +1,2 @@",
        " export async function reset(db: { execute: (q: string) => Promise<void> }) {",
        '+  await db.execute("DROP TABLE users");',
        " }",
      ].join("\n"),
    };
    const dropRes = evaluateOneWayDoors(starterCodeSqlConfig, ["src/db/reset.ts"], dropUsersDiff);
    expect(dropRes.classification).toBe("HUMAN_REVIEW_REQUIRED");
    expect(dropRes.matches[0]?.ruleId).toBe("destructive-sql-in-code");

    const truncateSessionsDiff = {
      "src/db/reset.ts": [
        "--- a/src/db/reset.ts",
        "+++ b/src/db/reset.ts",
        "@@ -1,1 +1,2 @@",
        " export async function clear(db: { execute: (q: string) => Promise<void> }) {",
        '+  await db.execute("TRUNCATE TABLE sessions");',
        " }",
      ].join("\n"),
    };
    expect(evaluateOneWayDoors(starterCodeSqlConfig, ["src/db/reset.ts"], truncateSessionsDiff).classification).toBe(
      "HUMAN_REVIEW_REQUIRED"
    );

    const unchangedContextDiff = {
      "src/db/legacy.ts": [
        "--- a/src/db/legacy.ts",
        "+++ b/src/db/legacy.ts",
        "@@ -4,4 +4,5 @@",
        ' // existing query retained',
        ' const sql = "DROP TABLE legacy_archive";',
        '+const unrelatedLabel = "ok";',
        " export { sql };",
      ].join("\n"),
    };
    expect(evaluateOneWayDoors(starterCodeSqlConfig, ["src/db/legacy.ts"], unchangedContextDiff).classification).toBe(
      "TWO_WAY_DOOR"
    );
  });
});
