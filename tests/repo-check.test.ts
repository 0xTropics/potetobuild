import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkRepoStructure } from "../src/core/repo-check.js";

const tempDirs: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-repocheck-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("checkRepoStructure", () => {
  it("passes on a minimal valid potetobuild-configured repo", () => {
    const dir = makeTempRepo({
      "AGENTS.md": "# Repo\n\nCommands: `npm run verify:static`\n",
      ".verify/feature-map.md": `# Feature Map\n\n## Feature: Home\n- **Reach:** Visit /\n- **Proof:** Heading renders\n`,
      ".verify/one-way-doors.yml": `version: 1\nrules:\n  - id: migrations\n    description: DB migrations\n    paths: ["migrations/**"]\n    action: require_human_review\n`,
      ".verify/boundaries.json": JSON.stringify({
        version: 1,
        include: ["src/**/*.ts"],
        rules: [],
      }),
      "package.json": JSON.stringify({
        name: "app",
        scripts: {
          "verify:static": "tsc --noEmit",
          "verify:runtime": "node .verify/runtime.mjs",
        },
      }),
    });

    const result = checkRepoStructure(dir);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("fails when AGENTS.md exceeds 120 lines or verify scripts are missing", () => {
    const longAgents = Array.from({ length: 130 }, (_, i) => `Line ${i + 1}`).join("\n");
    const dir = makeTempRepo({
      "AGENTS.md": longAgents,
      ".verify/feature-map.md": `# Feature Map\n\n## Feature: Home\n- **Reach:** Visit /\n- **Proof:** Heading renders\n`,
      ".verify/one-way-doors.yml": `version: 1\nrules:\n  - id: migrations\n    description: DB migrations\n    paths: ["migrations/**"]\n    action: require_human_review\n`,
      "package.json": JSON.stringify({ name: "app", scripts: {} }),
    });

    const result = checkRepoStructure(dir);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /120 lines/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /verify:static/.test(e))).toBe(true);
    expect(result.errors.some((e) => /verify:runtime/.test(e))).toBe(true);
  });
});
