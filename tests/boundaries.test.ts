import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkBoundariesInDir,
  extractImports,
  parseBoundariesConfig,
  resolveSpecifierTarget,
} from "../src/core/boundaries.js";

const tempDirs: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-boundaries-"));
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

describe("boundaries", () => {
  it("extracts static, type-only, re-export, dynamic import, template import, and require while ignoring comments", () => {
    const src = [
      "// import { ignored } from '../server/db.js';",
      "/* export * from '../server/secret.js'; */",
      "import { a } from './a.js';",
      "import type { T } from '../server/types.js';",
      "import { type B, val } from '../shared/ok.js';",
      "export { x } from '../server/x.js';",
      "const dyn = await import('../server/dyn.js');",
      "const tplDyn = `${await import('../server/tpl-inner.js')}`;",
      "const tplSpec = await import(`../server/tpl-spec.js`);",
      "const req = require('../server/req.js');",
    ].join("\n");

    const imports = extractImports(src, "src/client/view.ts");
    expect(imports.map((i) => ({ specifier: i.specifier, line: i.line, isTypeOnly: i.isTypeOnly }))).toEqual([
      { specifier: "./a.js", line: 3, isTypeOnly: false },
      { specifier: "../server/types.js", line: 4, isTypeOnly: true },
      { specifier: "../shared/ok.js", line: 5, isTypeOnly: false },
      { specifier: "../server/x.js", line: 6, isTypeOnly: false },
      { specifier: "../server/dyn.js", line: 7, isTypeOnly: false },
      { specifier: "../server/tpl-inner.js", line: 8, isTypeOnly: false },
      { specifier: "../server/tpl-spec.js", line: 9, isTypeOnly: false },
      { specifier: "../server/req.js", line: 10, isTypeOnly: false },
    ]);
  });

  it("still detects imports after JSX apostrophes and regex literals containing quotes", () => {
    const dir = makeTempRepo({
      "src/client/widget.tsx": [
        `export function Widget() {`,
        `  const pattern = /"/;`,
        `  return <p title={String(pattern)}>Don't skip boundary checks</p>;`,
        `}`,
        `export async function badLoader() {`,
        `  return import("../server/db.js");`,
        `}`,
      ].join("\n"),
      "src/server/db.ts": `export const db = true;\n`,
    });

    const config = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.{ts,tsx}"],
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

    const violations = checkBoundariesInDir(dir, config);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe("src/client/widget.tsx");
    expect(violations[0]?.line).toBe(6);
    expect(violations[0]?.ruleId).toBe("client-no-server");
  });

  it("resolves missing @/ aliases consistently and supports tsconfig ~/ paths and / root imports", () => {
    const dir = makeTempRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "~/*": ["./src/*"],
          },
        },
      }),
      "src/client/a.ts": [
        `import { x } from "~/server/db";`,
        `import { y } from "/src/server/db.ts";`,
        `import { z } from "@/server/missing";`,
        `export { x, y, z };`,
      ].join("\n"),
      "src/server/db.ts": `export const x = 1; export const y = 2;\n`,
    });

    expect(resolveSpecifierTarget("src/client/a.ts", "@/server/missing", dir)).toBe("src/server/missing");
    expect(resolveSpecifierTarget("src/client/a.ts", "@/server/missing")).toBe("src/server/missing");

    const config = parseBoundariesConfig(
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

    const violations = checkBoundariesInDir(dir, config);
    expect(violations).toHaveLength(3);
    expect(violations.map((v) => v.resolvedTarget)).toEqual([
      "src/server/db.ts",
      "src/server/db.ts",
      "src/server/missing",
    ]);
  });

  it("resolves paths inherited through tsconfig array extends", () => {
    const dir = makeTempRepo({
      "tsconfig.base.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "#srv/*": ["./src/server/*"],
          },
        },
      }),
      "tsconfig.json": JSON.stringify({
        extends: ["./tsconfig.base.json"],
      }),
      "src/client/a.ts": `import { db } from "#srv/db";\nexport { db };\n`,
      "src/server/db.ts": `export const db = 1;\n`,
    });

    const config = parseBoundariesConfig(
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

    const violations = checkBoundariesInDir(dir, config);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.resolvedTarget).toBe("src/server/db.ts");
  });

  it("resolves inherited paths relative to defining config file when baseUrl is omitted", () => {
    const dir = makeTempRepo({
      "configs/base.json": JSON.stringify({
        compilerOptions: {
          paths: {
            "#srv/*": ["../src/server/*"],
          },
        },
      }),
      "tsconfig.json": JSON.stringify({
        extends: ["./configs/base.json"],
      }),
      "src/client/a.ts": `import { db } from "#srv/db";\nexport { db };\n`,
      "src/server/db.ts": `export const db = 1;\n`,
    });

    const config = parseBoundariesConfig(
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

    const violations = checkBoundariesInDir(dir, config);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.resolvedTarget).toBe("src/server/db.ts");
  });

  it("blocks cross-boundary imports including type-only when allowTypeOnly is false", () => {
    const dir = makeTempRepo({
      "src/client/view.ts": `import type { Db } from "../server/db.js";\nexport const v = 1;\n`,
      "src/server/db.ts": `export interface Db { url: string }\n`,
      "src/shared/types.ts": `export interface SharedUser { id: string }\n`,
    });

    const config = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.ts"],
        rules: [
          {
            id: "client-no-server",
            from: "src/client/**",
            disallow: ["src/server/**"],
            allowTypeOnly: false,
            message: "Client cannot import server, not even types. Move shared types to src/shared.",
          },
        ],
      })
    );

    const violations = checkBoundariesInDir(dir, config);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe("src/client/view.ts");
    expect(violations[0]?.line).toBe(1);
    expect(violations[0]?.ruleId).toBe("client-no-server");
    expect(violations[0]?.message).toContain("shared");
  });

  it("allows type-only imports when allowTypeOnly is true and passes clean shared imports", () => {
    const dir = makeTempRepo({
      "src/client/view.ts": [
        `import type { Db } from "../server/db.js";`,
        `import type { SharedUser } from "../shared/types.js";`,
        `export const ok: SharedUser = { id: "1" };`,
      ].join("\n"),
      "src/server/db.ts": `export interface Db { url: string }\n`,
      "src/shared/types.ts": `export interface SharedUser { id: string }\n`,
    });

    const config = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.ts"],
        rules: [
          {
            id: "client-no-server",
            from: "src/client/**",
            disallow: ["src/server/**"],
            allowTypeOnly: true,
            message: "Runtime server import forbidden",
          },
        ],
      })
    );

    expect(checkBoundariesInDir(dir, config)).toEqual([]);
  });
});
