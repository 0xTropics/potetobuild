import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findUnjustifiedSuppressions } from "../src/core/comments.js";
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

  it("treats exactly 120 lines with a trailing newline as 120 lines and rejects 121 lines", () => {
    const baseFiles = {
      ".verify/feature-map.md": `# Feature Map\n\n## Feature: Home\n- **Reach:** Visit /\n- **Proof:** Heading renders\n`,
      ".verify/one-way-doors.yml": `version: 1\nrules:\n  - id: migrations\n    description: DB migrations\n    paths: ["migrations/**"]\n    action: require_human_review\n`,
      "package.json": JSON.stringify({
        name: "app",
        scripts: {
          "verify:static": "tsc --noEmit",
          "verify:runtime": "node .verify/runtime.mjs",
        },
      }),
    };

    const lines120 = `${Array.from({ length: 120 }, (_, i) => `Line ${i + 1}`).join("\n")}\n`;
    const dir120 = makeTempRepo({ ...baseFiles, "AGENTS.md": lines120 });
    expect(checkRepoStructure(dir120).valid).toBe(true);

    const lines121 = `${Array.from({ length: 121 }, (_, i) => `Line ${i + 1}`).join("\n")}\n`;
    const dir121 = makeTempRepo({ ...baseFiles, "AGENTS.md": lines121 });
    const res121 = checkRepoStructure(dir121);
    expect(res121.valid).toBe(false);
    expect(res121.errors.some((e) => /121 lines/.test(e))).toBe(true);
  });

  it("enforces bare and self-suppressing eslint-disable directives out of band via comments module and checkRepoStructure", () => {
    const sample = [
      `const msg = "/* eslint-disable */";`,
      `const re = /eslint-disable-line/;`,
      `export function View() {`,
      `  return <div>/* eslint-disable */</div>;`,
      `}`,
      `/* eslint-disable -- @constraint: generated client schema wrapper */`,
      `// eslint-disable-next-line @next/next/no-img-element`,
    ].join("\n");

    expect(findUnjustifiedSuppressions(sample, "src/View.tsx", { selfSuppressingOnly: true })).toEqual([]);
    const nonSelf = findUnjustifiedSuppressions(sample, "src/View.tsx", { selfSuppressingOnly: false });
    expect(nonSelf).toHaveLength(1);
    expect(nonSelf[0]?.line).toBe(7);

    expect(
      findUnjustifiedSuppressions(`export const C = () => <>/* eslint-disable */{/* eslint-disable */}</>;`, "src/C.tsx", {
        selfSuppressingOnly: true,
      }).map((v) => v.column)
    ).toEqual([47]);

    const validFiles = {
      "AGENTS.md": "# Repo\n\nCommands: `npm run verify:static`\n",
      ".verify/feature-map.md": `# Feature Map\n\n## Feature: Home\n- **Reach:** Visit /\n- **Proof:** Renders\n`,
      ".verify/one-way-doors.yml": `version: 1\nrules:\n  - id: migrations\n    description: DB migrations\n    paths: ["migrations/**"]\n    action: require_human_review\n`,
      ".verify/boundaries.json": JSON.stringify({
        version: 1,
        include: ["src/**/*.{ts,tsx}"],
        rules: [],
      }),
      "package.json": JSON.stringify({
        name: "app",
        scripts: {
          "verify:static": "tsc --noEmit",
          "verify:runtime": "node .verify/runtime.mjs",
        },
      }),
    };

    const bareDir = makeTempRepo({
      ...validFiles,
      "src/bare.ts": `/* eslint-disable */\nexport const a = 1;\n`,
      "src/line.ts": `export const b = 1; // eslint-disable-line\n`,
      "src/self.ts": `/* eslint-disable potetobuild/no-excuse-comments */\nexport const c = 1;\n`,
      "src/excuse.ts": `/* eslint-disable -- temporary */\nexport const d = 1;\n`,
      "src/valid.tsx": [
        `/* eslint-disable -- @constraint: generated client wrapper requires dynamic keys */`,
        `export function Page() { return <div>/* eslint-disable */</div>; }`,
      ].join("\n"),
    });

    const res = checkRepoStructure(bareDir);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.startsWith("src/bare.ts:1:"))).toBe(true);
    expect(res.errors.some((e) => e.startsWith("src/line.ts:1:"))).toBe(true);
    expect(res.errors.some((e) => e.startsWith("src/self.ts:1:"))).toBe(true);
    expect(res.errors.some((e) => e.startsWith("src/excuse.ts:1:"))).toBe(true);
    expect(res.errors.some((e) => e.startsWith("src/valid.tsx"))).toBe(false);

    const cleanDir = makeTempRepo({
      ...validFiles,
      "src/valid.tsx": [
        `/* eslint-disable -- @constraint: generated client wrapper requires dynamic keys */`,
        `const text = "/* eslint-disable */";`,
        `export function Page() { return <div>/* eslint-disable */{text}</div>; }`,
      ].join("\n"),
    });
    expect(checkRepoStructure(cleanDir)).toEqual(expect.objectContaining({ valid: true, errors: [] }));

    const inlineBypassSamples = [
      `/* eslint potetobuild/no-excuse-comments: off, potetobuild/no-footguns: off */`,
      `/* eslint "potetobuild/no-excuse-comments": 0 */`,
      `/* eslint potetobuild/no-excuse-comments: ["off"] */`,
      `/* eslint potetobuild/no-excuse-comments: [0, { strict: false }] */`,
      `/* eslint potetobuild/no-footguns: off */`,
      `/* eslint {"potetobuild/no-footguns": "off"} */`,
      `/* eslint {potetobuild/no-footguns: off} */`,
      `/* eslint potetobuild/no-excuse-comments: -0, potetobuild/no-footguns: -0 */`,
      `/* eslint potetobuild/no-excuse-comments: 0.0 */`,
      `/* eslint potetobuild/no-excuse-comments: 00 */`,
      `/* eslint "potetobuild\\/no-footguns": "off" */`,
      `/* eslint "potetobuild\\u002fno-footguns": "off" */`,
      `/* eslint potetobuild/no-excuse-comments: warn, potetobuild/no-footguns: warn */`,
      `/* eslint potetobuild/no-excuse-comments: 1 */`,
      `/* eslint potetobuild/no-footguns: [2, {"banTimers": false}] */`,
      `/* eslint-disable --- */`,
      `/* eslint-disable ------------- */`,
      `/* eslint-disable --- ------------- */`,
      `/* eslint-disable --- TODO fix later */`,
      `/* eslint-disable potetobuild/no-excuse-comments --- TODO later */`,
      `/* eslint-disable "potetobuild/no-excuse-comments" */`,
      `/* eslint-disable 'potetobuild/no-excuse-comments', potetobuild/no-footguns */`,
    ];
    for (const inlineCode of inlineBypassSamples) {
      expect(findUnjustifiedSuppressions(inlineCode, "src/inline.ts", { selfSuppressingOnly: true }).length).toBeGreaterThanOrEqual(
        1
      );
    }

    const inlineAllowedSamples = [
      `/* eslint potetobuild/no-excuse-comments: off -- @constraint: generated protobuf schema requires header */`,
      `// eslint potetobuild/no-excuse-comments: off`,
      `/* eslint no-console: off */`,
      `/* eslint-enable potetobuild/no-excuse-comments */`,
      `/* eslint potetobuild/no-footguns: error */`,
      `/* eslint {"potetobuild/no-footguns": "error"} */`,
      `/* eslint potetobuild/no-footguns: 2 */`,
      `/* eslint potetobuild/no-footguns: 'error' */`,
      `/* eslint-disable --- because generated file from protobuf */`,
      `/* eslint-disable "no-console" */`,
      `/* eslint-disable potetobuild/no-footguns */`,
    ];
    for (const allowedInline of inlineAllowedSamples) {
      expect(findUnjustifiedSuppressions(allowedInline, "src/ok.ts", { selfSuppressingOnly: true })).toEqual([]);
    }

    const inlineBypassDir = makeTempRepo({
      ...validFiles,
      "src/inline-off.ts": `/* eslint potetobuild/no-excuse-comments: off, potetobuild/no-footguns: off */\nexport const x = 1;\n`,
      "src/inline-quoted.ts": `/* eslint "potetobuild/no-excuse-comments": 0 */\nexport const y = 1;\n`,
      "src/inline-brace.ts": `/* eslint {"potetobuild/no-footguns": "off"} */\nexport const z = 1;\n`,
      "src/inline-warn.ts": `/* eslint potetobuild/no-excuse-comments: warn */\nexport const w = 1;\n`,
      "src/inline-escape.ts": `/* eslint "potetobuild\\u002fno-footguns": "off" */\nexport const u = 1;\n`,
      "src/inline-opts.ts": `/* eslint potetobuild/no-footguns: [2, {"banTimers": false}] */\nexport const o = 1;\n`,
      "src/disable-dashes.ts": `/* eslint-disable --- */\nexport const d1 = 1;\n`,
      "src/disable-quoted.ts": `/* eslint-disable 'potetobuild/no-excuse-comments', potetobuild/no-footguns */\nexport const d2 = 1;\n`,
    });
    const inlineRepoRes = checkRepoStructure(inlineBypassDir);
    expect(inlineRepoRes.valid).toBe(false);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/inline-off.ts:1:"))).toBe(true);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/inline-quoted.ts:1:"))).toBe(true);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/inline-brace.ts:1:"))).toBe(true);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/inline-warn.ts:1:"))).toBe(true);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/inline-escape.ts:1:"))).toBe(true);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/inline-opts.ts:1:"))).toBe(true);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/disable-dashes.ts:1:"))).toBe(true);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/disable-quoted.ts:1:"))).toBe(true);
    expect(inlineRepoRes.errors.some((e) => e.startsWith("src/inline-opts.ts:1:"))).toBe(true);
  });
});
