import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkBoundariesInDir,
  checkBoundariesWithReport,
  detectFileDirective,
  extractImports,
  isWorkspaceDisallowGlob,
  loadTsconfigPathAliases,
  parseBoundariesConfig,
  resolveSpecifierTarget,
} from "../src/core/boundaries.js";
import { compileGlobMatcher, escapeNextRouteSegments, escapeUnambiguousNextSegments } from "../src/core/glob.js";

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

  it("matches Next.js route groups and dynamic segments while preserving extglobs and char ranges", () => {
    const dir = makeTempRepo({
      "src/app/(auth)/login/[id]/page.tsx": `import { secret } from "@/server/admin";\nexport default function Page() { return String(secret); }\n`,
      "src/app/(api)/webhook/[...slug]/route.ts": `import { secret } from "@/server/admin";\nexport function GET() { return secret; }\n`,
      "src/app/[[...catchall]]/view.tsx": `import { secret } from "@/server/admin";\nexport const v = secret;\n`,
      "src/app/a/b.ts": `import { secret } from "@/server/admin";\nexport const b = secret;\n`,
      "src/app/1/x.ts": `export const ok = 1;\n`,
      "src/server/admin.ts": `export const secret = "s";\n`,
    });

    const config = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.{ts,tsx}"],
        rules: [
          {
            id: "route-group-no-server",
            from: "src/app/(auth)/login/[id]/**",
            disallow: ["src/server/**"],
            message: "Route group UI cannot import server.",
          },
          {
            id: "extglob-non-api-app",
            from: "src/app/!(api)/**",
            disallow: ["src/server/**"],
            message: "Non-api routes blocked from server.",
          },
          {
            id: "catchall-optional",
            from: "src/app/[[...catchall]]/**",
            disallow: ["src/server/**"],
            message: "Optional catchall blocked.",
          },
          {
            id: "alternation-and-range",
            from: "src/app/(a|c)/[a-z].ts",
            disallow: ["src/server/**"],
            message: "Alternation and range rule.",
          },
          {
            id: "catchall-slug",
            from: "src/app/(api)/webhook/[...slug]/**",
            disallow: ["src/server/**"],
            message: "Catch-all slug route blocked.",
          },
          {
            id: "negated-range-respects-literal",
            from: "src/app/(api)/[^0-9]*/**",
            disallow: ["src/server/**"],
            message: "Negated character range should still match non-digit dir.",
          },
        ],
      })
    );

    const violations = checkBoundariesInDir(dir, config);
    const byRule = violations.map((v) => `${v.ruleId}:${v.file}`);
    expect(byRule).toContain("route-group-no-server:src/app/(auth)/login/[id]/page.tsx");
    expect(byRule).toContain("extglob-non-api-app:src/app/(auth)/login/[id]/page.tsx");
    expect(byRule).toContain("catchall-optional:src/app/[[...catchall]]/view.tsx");
    expect(byRule).toContain("alternation-and-range:src/app/a/b.ts");
    expect(byRule).toContain("catchall-slug:src/app/(api)/webhook/[...slug]/route.ts");
    expect(byRule).toContain("negated-range-respects-literal:src/app/(api)/webhook/[...slug]/route.ts");
  });

  it("emits ruleStats and warnings when a boundary rule matches zero files", () => {
    const dir = makeTempRepo({
      "src/client/view.ts": `export const ok = 1;\n`,
      "src/server/db.ts": `export const db = 1;\n`,
    });

    const config = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.ts"],
        rules: [
          {
            id: "matched-rule",
            from: "src/client/**",
            disallow: ["src/server/**"],
            message: "No server",
          },
          {
            id: "dead-rule",
            from: "src/nonexistent/**",
            disallow: ["src/server/**"],
            message: "Never matches",
          },
        ],
      })
    );

    const report = checkBoundariesWithReport(dir, config);
    expect(report.violations).toEqual([]);
    expect(report.checkedFiles).toBe(2);
    expect(report.ruleStats).toEqual([
      { ruleId: "matched-rule", matchedFiles: 1, matchedDisallowFiles: 1, unmatchedDisallowPatterns: [] },
      { ruleId: "dead-rule", matchedFiles: 0, matchedDisallowFiles: 1, unmatchedDisallowPatterns: [] },
    ]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toContain("dead-rule");

    const deadDisallowConfig = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.ts"],
        rules: [
          {
            id: "dead-disallow-rule",
            from: "src/client/**",
            disallow: ["src/missing-server/**", "stripe", "node:fs", "@prisma/client"],
            message: "Missing server dir",
          },
        ],
      })
    );
    const deadDisallowReport = checkBoundariesWithReport(dir, deadDisallowConfig);
    expect(deadDisallowReport.ruleStats).toEqual([
      {
        ruleId: "dead-disallow-rule",
        matchedFiles: 1,
        matchedDisallowFiles: 0,
        unmatchedDisallowPatterns: ["src/missing-server/**"],
      },
    ]);
    expect(deadDisallowReport.warnings).toEqual([
      "Boundary rule 'dead-disallow-rule' disallow pattern 'src/missing-server/**' matched 0 workspace files.",
    ]);
  });

  it("resolves aliases from tsconfig references and nearest nested tsconfig.json", () => {
    const dir = makeTempRepo({
      "tsconfig.json": JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.web.json" }],
      }),
      "tsconfig.web.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@renderer/*": ["./src/renderer/*"],
          },
        },
      }),
      "src/renderer/ui/App.tsx": `import { db } from "@renderer/main/secret";\nexport const App = db;\n`,
      "src/renderer/main/secret.ts": `export const db = 1;\n`,
      "mobile/tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@/*": ["./src/*"],
          },
        },
      }),
      "mobile/src/screens/Home.tsx": `import { session } from "@/lib/session";\nexport const Home = session;\n`,
      "mobile/src/lib/session.ts": `export const session = "ok";\n`,
      "src/lib/session.ts": `export const wrongSession = "root";\n`,
    });

    const config = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.{ts,tsx}", "mobile/**/*.{ts,tsx}"],
        rules: [
          {
            id: "ui-no-main",
            from: "src/renderer/ui/**",
            disallow: ["src/renderer/main/**"],
            message: "UI cannot import main",
          },
          {
            id: "mobile-no-root-lib",
            from: "mobile/**",
            disallow: ["src/lib/**"],
            message: "Mobile uses its own alias",
          },
        ],
      })
    );

    const violations = checkBoundariesInDir(dir, config);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.ruleId).toBe("ui-no-main");
    expect(violations[0]?.resolvedTarget).toBe("src/renderer/main/secret.ts");
  });

  it("enforces fromDirective strictly on leading directive prologues", () => {
    expect(detectFileDirective(`'use client';\nimport { x } from './x';\n`, "a.tsx")).toBe("use client");
    expect(detectFileDirective(`// "use client";\nimport { x } from './x';\n`, "a.tsx")).toBeNull();
    expect(detectFileDirective(`import { x } from './x';\nfunction f() { "use client"; }\n`, "a.tsx")).toBeNull();
    expect(detectFileDirective(`"use server";\nexport async function act() {}\n`, "a.ts")).toBe("use server");

    expect(() =>
      parseBoundariesConfig(
        JSON.stringify({
          version: 1,
          include: ["src/**/*.ts"],
          rules: [
            {
              id: "bad-dir",
              from: "src/**",
              fromDirective: "use strict",
              disallow: ["src/server/**"],
              message: "Bad directive",
            },
          ],
        })
      )
    ).toThrow(/fromDirective/i);

    const dir = makeTempRepo({
      "src/app/widget.tsx": `"use client";\nimport { db } from "../server/db";\nexport const w = db;\n`,
      "src/app/page.tsx": `// "use client";\nimport { db } from "../server/db";\nexport const p = db;\n`,
      "src/app/actions.ts": `"use server";\nimport { secret } from "../internal/secret";\nexport const a = secret;\n`,
      "src/server/db.ts": `export const db = 1;\n`,
      "src/internal/secret.ts": `export const secret = 2;\n`,
    });

    const config = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.{ts,tsx}"],
        rules: [
          {
            id: "use-client-no-server",
            from: "src/app/**",
            fromDirective: "use client",
            disallow: ["src/server/**"],
            message: "Client components cannot import server modules.",
          },
          {
            id: "use-server-no-internal",
            from: "src/app/**",
            fromDirective: "use server",
            disallow: ["src/internal/**"],
            message: "Server actions cannot import internal.",
          },
        ],
      })
    );

    const report = checkBoundariesWithReport(dir, config);
    expect(report.violations.map((v) => `${v.ruleId}:${v.file}`)).toEqual([
      "use-server-no-internal:src/app/actions.ts",
      "use-client-no-server:src/app/widget.tsx",
    ]);
    expect(report.ruleStats).toEqual([
      { ruleId: "use-client-no-server", matchedFiles: 1, matchedDisallowFiles: 1, unmatchedDisallowPatterns: [] },
      { ruleId: "use-server-no-internal", matchedFiles: 1, matchedDisallowFiles: 1, unmatchedDisallowPatterns: [] },
    ]);

    expect(detectFileDirective(`"use\\x20client";\nimport { x } from "./x";\n`, "a.tsx")).toBeNull();
    expect(detectFileDirective(`("use client");\nimport { x } from "./x";\n`, "a.tsx")).toBeNull();
    expect(detectFileDirective(`("use client");\n"use server";\n`, "a.tsx")).toBeNull();
    expect(detectFileDirective(`"use strict";\n"use client";\nexport const x = 1;\n`, "a.tsx")).toBe("use client");
  });

  it("supports brace-listed route groups and intercepting routes while preserving glob character classes", () => {
    const bracketMatcher = compileGlobMatcher("src/**/[abc].ts");
    expect(bracketMatcher("src/a.ts")).toBe(true);
    expect(bracketMatcher("src/c.ts")).toBe(true);
    expect(bracketMatcher("src/[abc].ts")).toBe(true);
    expect(bracketMatcher("src/d.ts")).toBe(false);

    const mixedRangeMatcher = compileGlobMatcher("src/**/[ab-z].ts");
    expect(mixedRangeMatcher("src/c.ts")).toBe(true);
    expect(mixedRangeMatcher("src/[ab-z].ts")).toBe(false);

    const identRangeMatcher = compileGlobMatcher("src/**/[_a-zA-Z].ts");
    expect(identRangeMatcher("src/_.ts")).toBe(true);
    expect(identRangeMatcher("src/Z.ts")).toBe(true);
    expect(identRangeMatcher("src/[_a-zA-Z].ts")).toBe(false);

    const braceGroupMatcher = compileGlobMatcher("src/app/{(auth),(shop)}/**");
    expect(braceGroupMatcher("src/app/(auth)/a.ts")).toBe(true);
    expect(braceGroupMatcher("src/app/(shop)/b.ts")).toBe(true);
    expect(braceGroupMatcher("src/app/auth/a.ts")).toBe(false);

    const interceptSameMatcher = compileGlobMatcher("src/app/@modal/(.)photo/[id]/**");
    expect(interceptSameMatcher("src/app/@modal/(.)photo/[id]/page.tsx")).toBe(true);
    expect(interceptSameMatcher("src/app/@modal/photo/[id]/page.tsx")).toBe(false);

    expect(compileGlobMatcher("src/app/(..)settings/**")("src/app/(..)settings/page.tsx")).toBe(true);
    expect(compileGlobMatcher("src/app/(..)(..)root/**")("src/app/(..)(..)root/page.tsx")).toBe(true);
    expect(compileGlobMatcher("src/app/(...)modal/**")("src/app/(...)modal/page.tsx")).toBe(true);

    expect(escapeUnambiguousNextSegments("src/**/[abc].ts")).toBe("src/**/[abc].ts");
    expect(escapeNextRouteSegments("src/**/[ab-z].ts")).toBe("src/**/[ab-z].ts");
    expect(escapeNextRouteSegments("src/app/{(auth),(shop)}/[id]/page.tsx")).toBe(
      "src/app/{\\(auth\\),\\(shop\\)}/\\[id\\]/page.tsx"
    );

    const negatedBraceMatcher = compileGlobMatcher("!{app/(auth)/**,lib/**}");
    expect(negatedBraceMatcher("app/(auth)/x.ts")).toBe(false);
    expect(negatedBraceMatcher("lib/a.ts")).toBe(false);
    expect(negatedBraceMatcher("src/x.ts")).toBe(true);
  });

  it("classifies external package globs as external while warning on missing workspace or @/ patterns", () => {
    const dir = makeTempRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@/*": ["./src/*"] },
        },
      }),
      "src/client/view.ts": `export const view = 1;\n`,
      "src/server/db.ts": `export const db = 1;\n`,
    });

    for (const extPattern of [
      "stripe/*",
      "next/**",
      "chart.js",
      "lodash.debounce",
      "socket.io",
      "@supabase/*",
      "@prisma/client",
      "node:fs",
    ]) {
      expect(isWorkspaceDisallowGlob(extPattern, dir)).toBe(false);
    }
    expect(isWorkspaceDisallowGlob("src/missing-server/**", dir)).toBe(true);
    expect(isWorkspaceDisallowGlob("@/server/**", dir)).toBe(true);

    const config = parseBoundariesConfig(
      JSON.stringify({
        version: 1,
        include: ["src/**/*.ts"],
        rules: [
          {
            id: "external-vs-workspace",
            from: "src/client/**",
            disallow: [
              "stripe/*",
              "next/**",
              "chart.js",
              "lodash.debounce",
              "socket.io",
              "@supabase/*",
              "@prisma/client",
              "node:fs",
              "src/missing-server/**",
              "@/server/**",
            ],
            message: "Keep server and external dependencies separate.",
          },
        ],
      })
    );

    const report = checkBoundariesWithReport(dir, config);
    expect(report.ruleStats).toEqual([
      {
        ruleId: "external-vs-workspace",
        matchedFiles: 1,
        matchedDisallowFiles: 0,
        unmatchedDisallowPatterns: ["src/missing-server/**", "@/server/**"],
      },
    ]);
    expect(report.warnings).toEqual([
      "Boundary rule 'external-vs-workspace' disallow pattern 'src/missing-server/**' matched 0 workspace files.",
      "Boundary rule 'external-vs-workspace' disallow pattern '@/server/**' matched 0 workspace files.",
    ]);
  });

  it("does not inherit tsconfig references from an extended base config", () => {
    const dir = makeTempRepo({
      "tsconfig.base.json": JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.secret.json" }],
        compilerOptions: {
          baseUrl: ".",
          paths: { "@shared/*": ["./src/shared/*"] },
        },
      }),
      "tsconfig.secret.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@secret/*": ["./src/server/*"] },
        },
      }),
      "tsconfig.json": JSON.stringify({
        extends: "./tsconfig.base.json",
        compilerOptions: {},
      }),
      "src/shared/ok.ts": `export const ok = 1;\n`,
      "src/server/db.ts": `export const db = 1;\n`,
    });

    const loaded = loadTsconfigPathAliases(dir);
    expect(loaded.paths["@shared/*"]).toEqual(["src/shared/*"]);
    expect(loaded.paths["@secret/*"]).toBeUndefined();
  });
});
