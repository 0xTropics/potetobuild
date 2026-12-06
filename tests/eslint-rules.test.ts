import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { afterEach, describe, expect, it } from "vitest";
import { createPotetoBuildConfig } from "../src/eslint/index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-eslint-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("potetobuild ESLint rules", () => {
  it("flags cross-boundary imports after JSX apostrophes, raw timers, useEffect, bare suppressions, and excuse comments", async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, ".verify"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".verify", "boundaries.json"),
      JSON.stringify({
        version: 1,
        include: ["src/**/*.{ts,tsx}"],
        rules: [
          {
            id: "client-no-server",
            from: "src/client/**",
            disallow: ["src/server/**"],
            allowTypeOnly: false,
            message: "Client must not import server; move shared types to src/shared.",
          },
        ],
      })
    );

    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts", "**/*.tsx"],
          languageOptions: { parser: tseslint.parser },
        },
        ...createPotetoBuildConfig({
          rootDir: dir,
          banTimers: true,
          banUseEffect: true,
        }),
      ],
    });

    const badCode = [
      `export function View() {`,
      `  const s = \`\${await import("../server/tpl.js")}\`;`,
      `  return <p data-s={s}>Don't bypass checks</p>;`,
      `}`,
      `export function run() {`,
      `  // eslint-disable-next-line potetobuild/no-footguns`,
      `  setTimeout(() => {}, 10);`,
      `  useEffect(() => {}, []);`,
      `}`,
      `export async function sneak() {`,
      `  return import("../server/db.js");`,
      `}`,
      `export function dynamicRequire(name: string) {`,
      `  return require(\`../server/\${name}.js\`);`,
      `}`,
      `import eqDb = require("../server/db.js");`,
      `export { eqDb };`,
    ].join("\n");

    const [result] = await eslint.lintText(badCode, {
      filePath: path.join(dir, "src/client/widget.tsx"),
    });

    const messages = result?.messages ?? [];
    const ruleIds = new Set(messages.map((m) => m.ruleId));
    expect(ruleIds.has("potetobuild/no-cross-boundary-imports")).toBe(true);
    expect(ruleIds.has("potetobuild/no-excuse-comments")).toBe(true);
    expect(ruleIds.has("potetobuild/no-footguns")).toBe(true);
    expect(messages.filter((m) => m.ruleId === "potetobuild/no-cross-boundary-imports")).toHaveLength(4);
  });

  it("allows timers in allowlisted files, JSDoc, and eslint-disable with @constraint:", async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, ".verify"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".verify", "boundaries.json"),
      JSON.stringify({
        version: 1,
        include: ["src/**/*.ts"],
        rules: [
          {
            id: "client-no-server",
            from: "src/client/**",
            disallow: ["src/server/**"],
            allowTypeOnly: false,
            message: "Client cannot import server.",
          },
        ],
      })
    );

    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
        },
        ...createPotetoBuildConfig({
          rootDir: dir,
          banTimers: true,
          allowTimersInFiles: ["src/verify/**"],
          strictComments: true,
        }),
      ],
    });

    const cleanHelper = [
      `/**`,
      ` * Wait briefly before escalating signal.`,
      ` */`,
      `export function waitBriefly() {`,
      `  return new Promise<void>((resolve) => {`,
      `    setTimeout(resolve, 10);`,
      `  });`,
      `}`,
    ].join("\n");

    const [verifyRes] = await eslint.lintText(cleanHelper, {
      filePath: path.join(dir, "src/verify/timer.ts"),
    });
    expect(verifyRes?.messages ?? []).toEqual([]);

    const constrainedDisable = [
      `export function waitWithConstraint(fn: () => void) {`,
      `  // eslint-disable-next-line potetobuild/no-footguns -- @constraint: third-party SDK requires macrotask yield`,
      `  setTimeout(fn, 0);`,
      `}`,
    ].join("\n");

    const [constrainedRes] = await eslint.lintText(constrainedDisable, {
      filePath: path.join(dir, "src/client/adapter.ts"),
    });
    expect(constrainedRes?.messages ?? []).toEqual([]);

    const typeOnlyReExportEslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
        },
        ...createPotetoBuildConfig({
          rootDir: dir,
          boundaries: [
            {
              id: "client-no-server-runtime",
              from: "src/client/**",
              disallow: ["src/server/**"],
              allowTypeOnly: true,
              message: "Runtime server import forbidden",
            },
          ],
        }),
      ],
    });
    const [typeExportRes] = await typeOnlyReExportEslint.lintText(
      `export { type Db } from "../server/db.js";\n`,
      { filePath: path.join(dir, "src/client/reexport.ts") }
    );
    expect(typeExportRes?.messages ?? []).toEqual([]);
  });
});
