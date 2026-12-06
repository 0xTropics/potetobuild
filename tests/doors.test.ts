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
});
