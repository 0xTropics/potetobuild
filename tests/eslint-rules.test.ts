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

  it("supports fromDirective, Next.js allowlist globs, JSDoc wording, and standard ESLint disable reasons", async () => {
    const dir = makeTempDir();
    const dummyNextPlugin = {
      rules: {
        "no-img-element": {
          meta: { docs: { description: "test stub" } },
          create: () => ({}),
        },
      },
    };
    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts", "**/*.tsx"],
          languageOptions: { parser: tseslint.parser },
          linterOptions: { reportUnusedDisableDirectives: "off" },
          plugins: { "@next/next": dummyNextPlugin },
        },
        ...createPotetoBuildConfig({
          rootDir: dir,
          banTimers: true,
          allowTimersInFiles: ["src/app/(auth)/[id]/**"],
          boundaries: [
            {
              id: "client-directive-no-server",
              from: "src/app/**",
              fromDirective: "use client",
              disallow: ["src/server/**"],
              message: "Client directive files cannot import server code.",
            },
          ],
        }),
      ],
    });

    const clientFile = `"use client";\nimport { db } from "../../server/db";\nexport const C = db;\n`;
    const [clientRes] = await eslint.lintText(clientFile, {
      filePath: path.join(dir, "src/app/(auth)/widget.tsx"),
    });
    expect(clientRes?.messages.map((m) => m.ruleId)).toEqual(["potetobuild/no-cross-boundary-imports"]);

    const serverComponentFile = `import { db } from "../../server/db";\nexport const Page = db;\n`;
    const [serverRes] = await eslint.lintText(serverComponentFile, {
      filePath: path.join(dir, "src/app/(auth)/page.tsx"),
    });
    expect(serverRes?.messages ?? []).toEqual([]);

    const escapedDirective = `"use\\x20client";\nimport { db } from "../../server/db";\nexport const Esc = db;\n`;
    const [escapedDirRes] = await eslint.lintText(escapedDirective, {
      filePath: path.join(dir, "src/app/(auth)/escaped.tsx"),
    });
    expect(escapedDirRes?.messages ?? []).toEqual([]);

    const parenthesizedDirective = `("use client");\nimport { db } from "../../server/db";\nexport const Paren = db;\n`;
    const [parenDirRes] = await eslint.lintText(parenthesizedDirective, {
      filePath: path.join(dir, "src/app/(auth)/paren.tsx"),
    });
    expect(parenDirRes?.messages ?? []).toEqual([]);

    const afterUseStrict = `"use strict";\n"use client";\nimport { db } from "../../server/db";\nexport const StrictClient = db;\n`;
    const [strictClientRes] = await eslint.lintText(afterUseStrict, {
      filePath: path.join(dir, "src/app/(auth)/strict-client.tsx"),
    });
    expect(strictClientRes?.messages.map((m) => m.ruleId)).toEqual(["potetobuild/no-cross-boundary-imports"]);

    const allowedTimerCode = [
      `/** Toast helper preserves legacy signature for now; safe wrapper. */`,
      `export function showLater() {`,
      `  setTimeout(() => {}, 10);`,
      `}`,
      `export function avatar() {`,
      `  // eslint-disable-next-line @next/next/no-img-element -- renders local blob URL from FileReader`,
      `  return "img";`,
      `}`,
    ].join("\n");
    const [allowedRes] = await eslint.lintText(allowedTimerCode, {
      filePath: path.join(dir, "src/app/(auth)/[id]/toast.ts"),
    });
    expect(allowedRes?.messages ?? []).toEqual([]);

    const badComments = [
      `/** TODO remove me */`,
      `// for now keep skipping`,
      `// eslint-disable-next-line @next/next/no-img-element -- temporary workaround`,
      `// eslint-disable-next-line @next/next/no-img-element`,
      `export const x = 1;`,
    ].join("\n");
    const [badCommentsRes] = await eslint.lintText(badComments, {
      filePath: path.join(dir, "src/app/plain.ts"),
    });
    expect(badCommentsRes?.messages.filter((m) => m.ruleId === "potetobuild/no-excuse-comments")).toHaveLength(4);

    const strictConstraintEslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
          linterOptions: { reportUnusedDisableDirectives: "off" },
          plugins: { "@next/next": dummyNextPlugin },
        },
        ...createPotetoBuildConfig({
          rootDir: dir,
          requireConstraintTag: true,
        }),
      ],
    });
    const [missingTagRes] = await strictConstraintEslint.lintText(
      `// eslint-disable-next-line @next/next/no-img-element -- renders local blob URL cleanly\nexport const img = 1;\n`,
      { filePath: path.join(dir, "src/app/strict.ts") }
    );
    expect(missingTagRes?.messages.map((m) => m.ruleId)).toEqual(["potetobuild/no-excuse-comments"]);

    const [inlineOffRes] = await eslint.lintText(
      `/* eslint potetobuild/no-footguns: off */\nsetTimeout(() => {}, 1);\n`,
      { filePath: path.join(dir, "src/app/inline-off.ts") }
    );
    expect(inlineOffRes?.messages.map((m) => m.ruleId)).toEqual(["potetobuild/no-excuse-comments"]);

    const [inlineArrayZeroRes] = await eslint.lintText(
      `/* eslint potetobuild/no-footguns: [0, {}] */\nsetTimeout(() => {}, 1);\n`,
      { filePath: path.join(dir, "src/app/inline-zero.ts") }
    );
    expect(inlineArrayZeroRes?.messages.map((m) => m.ruleId)).toEqual(["potetobuild/no-excuse-comments"]);

    const [inlineConstrainedRes] = await eslint.lintText(
      `/* eslint potetobuild/no-footguns: ["off"] -- @constraint: third-party SDK clock hook requires timer */\nsetTimeout(() => {}, 1);\n`,
      { filePath: path.join(dir, "src/app/inline-constrained.ts") }
    );
    expect(inlineConstrainedRes?.messages ?? []).toEqual([]);

    const [inlineNonPotetoRes] = await eslint.lintText(
      `/* eslint no-console: off, potetobuild/no-footguns: error */\nexport const cleanInline = 1;\n`,
      { filePath: path.join(dir, "src/app/inline-other.ts") }
    );
    expect(inlineNonPotetoRes?.messages ?? []).toEqual([]);

    const [inlineNumericErrorRes] = await eslint.lintText(
      `/* eslint potetobuild/no-footguns: 2 */\nexport const cleanNumeric = 1;\n`,
      { filePath: path.join(dir, "src/app/inline-num-err.ts") }
    );
    expect(inlineNumericErrorRes?.messages ?? []).toEqual([]);

    const inProcessInlineOverrides = [
      `/* eslint {"potetobuild/no-footguns": "off"} */\nsetTimeout(() => {}, 1);\n`,
      `/* eslint {potetobuild/no-footguns: off} */\nsetTimeout(() => {}, 1);\n`,
      `/* eslint potetobuild/no-footguns: -0 */\nsetTimeout(() => {}, 1);\n`,
      `/* eslint potetobuild/no-footguns: 0.0 */\nsetTimeout(() => {}, 1);\n`,
      `/* eslint "potetobuild\\/no-footguns": "off" */\nsetTimeout(() => {}, 1);\n`,
      `/* eslint "potetobuild\\u002fno-footguns": "off" */\nsetTimeout(() => {}, 1);\n`,
      `/* eslint potetobuild/no-footguns: warn */\nsetTimeout(() => {}, 1);\n`,
      `/* eslint potetobuild/no-footguns: 1 */\nsetTimeout(() => {}, 1);\n`,
      `/* eslint potetobuild/no-footguns: [2, {"banTimers": false}] */\nsetTimeout(() => {}, 1);\n`,
    ];
    for (let idx = 0; idx < inProcessInlineOverrides.length; idx++) {
      const [res] = await eslint.lintText(inProcessInlineOverrides[idx]!, {
        filePath: path.join(dir, `src/app/inline-override-${idx}.ts`),
      });
      expect(res?.messages.some((m) => m.ruleId === "potetobuild/no-excuse-comments")).toBe(true);
    }

    const scopedIgnoresEslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
          rules: { "no-console": "error" },
        },
        ...createPotetoBuildConfig({
          rootDir: dir,
          ignores: ["src/ignored/**"],
        }),
      ],
    });
    const [ignoredFileRes] = await scopedIgnoresEslint.lintText(
      `console.log(1);\nsetTimeout(() => {}, 1);\n`,
      { filePath: path.join(dir, "src/ignored/timer.ts") }
    );
    expect(ignoredFileRes?.messages.map((m) => m.ruleId)).toEqual(["no-console"]);

    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({ files: [], references: [{ path: "./tsconfig.web.json" }] })
    );
    fs.writeFileSync(
      path.join(dir, "tsconfig.web.json"),
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@web/*": ["./src/server/*"] } } })
    );
    fs.mkdirSync(path.join(dir, "mobile", "src", "lib"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "mobile", "tsconfig.json"),
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } } })
    );
    fs.writeFileSync(path.join(dir, "mobile", "src", "lib", "local.ts"), "export const ok = 1;\n");
    fs.mkdirSync(path.join(dir, "src", "server"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "server", "secret.ts"), "export const secret = 1;\n");

    const multiTsEslint = new ESLint({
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
              id: "ui-no-server",
              from: "src/client/**",
              disallow: ["src/server/**"],
              message: "No server import",
            },
            {
              id: "mobile-no-root-src",
              from: "mobile/**",
              disallow: ["src/**"],
              message: "Mobile uses its own alias",
            },
          ],
        }),
      ],
    });

    const [webRefViolation] = await multiTsEslint.lintText(
      `import { secret } from "@web/secret";\nexport const s = secret;\n`,
      { filePath: path.join(dir, "src/client/view.ts") }
    );
    expect(webRefViolation?.messages.map((m) => m.ruleId)).toEqual(["potetobuild/no-cross-boundary-imports"]);

    const [mobileAliasOk] = await multiTsEslint.lintText(
      `import { ok } from "@/lib/local";\nexport const m = ok;\n`,
      { filePath: path.join(dir, "mobile/src/app.ts") }
    );
    expect(mobileAliasOk?.messages ?? []).toEqual([]);
  });

  it("invalidates cached tsconfig aliases when a previously missing referenced tsconfig is created", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({ files: [], references: [{ path: "./tsconfig.late.json" }] })
    );
    fs.mkdirSync(path.join(dir, "src", "server"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "server", "secret.ts"), "export const secret = 1;\n");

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
          boundaries: [
            {
              id: "ui-no-server",
              from: "src/client/**",
              disallow: ["src/server/**"],
              message: "No server import",
            },
          ],
        }),
      ],
    });

    const [before] = await eslint.lintText(
      `import { secret } from "@late/secret";\nexport const s = secret;\n`,
      { filePath: path.join(dir, "src/client/view.ts") }
    );
    expect(before?.messages ?? []).toEqual([]);

    fs.writeFileSync(
      path.join(dir, "tsconfig.late.json"),
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@late/*": ["./src/server/*"] } } })
    );

    const [after] = await eslint.lintText(
      `import { secret } from "@late/secret";\nexport const s = secret;\n`,
      { filePath: path.join(dir, "src/client/view.ts") }
    );
    expect(after?.messages.map((m) => m.ruleId)).toEqual(["potetobuild/no-cross-boundary-imports"]);
  });
});
