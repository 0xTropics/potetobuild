import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareSemver, parseSemverTuple, readUpgradeFacts } from "../src/core/upgrade.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pb-upgrade-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

const CURRENT_RUNTIME = [
  'import { assertSafeRuntimeEnv, createProofRun, parseRuntimeArgs, selectRuntimeFlows } from "potetobuild/verify";',
  "assertSafeRuntimeEnv();",
  "const args = parseRuntimeArgs();",
  "",
].join("\n");

const CURRENT_CI = [
  "      - name: Guard dependency and CI one-way doors",
  '        run: git diff --quiet "origin/${BASE_REF}...HEAD" -- package.json .github/workflows/potetobuild-ci.yml',
  "      - run: npm ci",
  "",
].join("\n");

const OLD_CI = ["      - run: npm ci", "      - run: npx potetobuild check-doors", ""].join("\n");

function writeFile(root: string, rel: string, content: string): void {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function makeRepo(options: {
  pkg?: Record<string, unknown>;
  installed?: string;
  runtime?: string;
  ci?: string;
  tsconfig?: boolean;
  verify?: boolean;
}): string {
  const root = makeTempDir();
  if (options.verify !== false) writeFile(root, ".verify/feature-map.md", "# Feature map\n");
  if (options.pkg) writeFile(root, "package.json", JSON.stringify(options.pkg));
  if (options.installed) {
    writeFile(root, "node_modules/potetobuild/package.json", JSON.stringify({ name: "potetobuild", version: options.installed }));
  }
  if (options.runtime !== undefined) writeFile(root, ".verify/runtime.mjs", options.runtime);
  if (options.ci !== undefined) writeFile(root, ".github/workflows/potetobuild-ci.yml", options.ci);
  if (options.tsconfig) writeFile(root, "tsconfig.json", "{}\n");
  return root;
}

function gapIds(root: string, cliVersion: string | null = "0.4.0"): string[] {
  return readUpgradeFacts(root, cliVersion).gaps.map((gap) => gap.id);
}

describe("parseSemverTuple", () => {
  it("parses plain versions, tags, and ranges", () => {
    expect(parseSemverTuple("0.4.0")).toEqual([0, 4, 0]);
    expect(parseSemverTuple("v0.4.0")).toEqual([0, 4, 0]);
    expect(parseSemverTuple("^0.3.0")).toEqual([0, 3, 0]);
    expect(parseSemverTuple("~0.4.1")).toEqual([0, 4, 1]);
    expect(parseSemverTuple(">=0.4.0")).toEqual([0, 4, 0]);
  });

  it("parses only the fragment of a git spec", () => {
    expect(parseSemverTuple("github:0xTropics/potetobuild#v0.2.0")).toEqual([0, 2, 0]);
    expect(parseSemverTuple("git+https://github.com/0xTropics/potetobuild.git#0.3.0")).toEqual([0, 3, 0]);
    expect(parseSemverTuple("github:0xTropics/potetobuild#main")).toBeNull();
    expect(parseSemverTuple("github:0xTropics/potetobuild")).toBeNull();
    expect(parseSemverTuple("0xTropics/potetobuild")).toBeNull();
    expect(parseSemverTuple("latest")).toBeNull();
  });
});

describe("compareSemver", () => {
  it("orders by major, minor, then patch", () => {
    expect(compareSemver([0, 2, 0], [0, 4, 0])).toBe(-1);
    expect(compareSemver([0, 4, 0], [0, 4, 0])).toBe(0);
    expect(compareSemver([1, 0, 0], [0, 9, 9])).toBe(1);
    expect(compareSemver([0, 4, 2], [0, 4, 1])).toBe(1);
  });
});

describe("readUpgradeFacts", () => {
  it("skips a repo that is not bootstrapped", () => {
    const root = makeRepo({ verify: false, pkg: { name: "demo", devDependencies: { potetobuild: "^0.1.0" } } });
    expect(readUpgradeFacts(root, "0.4.0")).toEqual({
      currentCliVersion: "0.4.0",
      repoDependencySpec: null,
      installedVersion: null,
      needsUpgrade: false,
      gaps: [],
    });
  });

  it("skips the potetobuild repository itself", () => {
    const root = makeRepo({ pkg: { name: "potetobuild", version: "0.1.0" }, runtime: "// old\n", ci: OLD_CI });
    const facts = readUpgradeFacts(root, "0.4.0");
    expect(facts.needsUpgrade).toBe(false);
    expect(facts.gaps).toEqual([]);
    expect(facts.repoDependencySpec).toBeNull();
  });

  it("flags an older dependency spec and prefers the installed version when present", () => {
    const fromSpec = makeRepo({ pkg: { name: "demo", devDependencies: { potetobuild: "github:0xTropics/potetobuild#v0.2.0" } } });
    const specFacts = readUpgradeFacts(fromSpec, "0.4.0");
    expect(specFacts.repoDependencySpec).toBe("github:0xTropics/potetobuild#v0.2.0");
    expect(specFacts.installedVersion).toBeNull();
    expect(specFacts.needsUpgrade).toBe(true);
    expect(specFacts.gaps).toHaveLength(1);
    expect(specFacts.gaps[0]!.id).toBe("potetobuild-version");
    expect(specFacts.gaps[0]!.message).toContain("0.2.0");
    expect(specFacts.gaps[0]!.message).toContain("v0.4.0");

    const installedCurrent = makeRepo({
      pkg: { name: "demo", devDependencies: { potetobuild: "github:0xTropics/potetobuild#v0.2.0" } },
      installed: "0.4.0",
    });
    const installedFacts = readUpgradeFacts(installedCurrent, "0.4.0");
    expect(installedFacts.installedVersion).toBe("0.4.0");
    expect(installedFacts.gaps).toEqual([]);

    const installedOld = makeRepo({ pkg: { name: "demo", dependencies: { potetobuild: "^0.4.0" } }, installed: "0.3.1" });
    expect(gapIds(installedOld)).toEqual(["potetobuild-version"]);
  });

  it("does not flag a floating git ref, a missing CLI version, or a newer dependency", () => {
    const floating = makeRepo({ pkg: { name: "demo", devDependencies: { potetobuild: "github:0xTropics/potetobuild#main" } } });
    expect(gapIds(floating)).toEqual([]);

    const older = makeRepo({ pkg: { name: "demo", devDependencies: { potetobuild: "^0.2.0" } } });
    expect(gapIds(older, null)).toEqual([]);
    expect(readUpgradeFacts(older).currentCliVersion).toBeNull();

    const newer = makeRepo({ pkg: { name: "demo", devDependencies: { potetobuild: "^0.5.0" } } });
    expect(gapIds(newer)).toEqual([]);
  });

  it("flags a runtime harness missing the env guard or --flow support", () => {
    const old = makeRepo({ pkg: { name: "demo" }, runtime: 'import { createProofRun } from "potetobuild/verify";\n' });
    expect(gapIds(old)).toEqual(["runtime-env-guard", "runtime-flow-filter"]);

    const guardOnly = makeRepo({ pkg: { name: "demo" }, runtime: "assertSafeRuntimeEnv();\n" });
    expect(gapIds(guardOnly)).toEqual(["runtime-flow-filter"]);

    const selectOnly = makeRepo({ pkg: { name: "demo" }, runtime: "assertSafeRuntimeEnv();\nselectRuntimeFlows(flows, []);\n" });
    expect(gapIds(selectOnly)).toEqual([]);
  });

  it("flags a Next.js 15.5+ typecheck script without next typegen and skips older Next.js", () => {
    const pkgFor = (next: string, typecheck = "tsc --noEmit") => ({
      name: "demo",
      dependencies: { next },
      scripts: { typecheck },
    });
    expect(gapIds(makeRepo({ pkg: pkgFor("^15.5.0"), tsconfig: true }))).toEqual(["nextjs-typegen"]);
    expect(gapIds(makeRepo({ pkg: pkgFor("16.0.1"), tsconfig: true }))).toEqual(["nextjs-typegen"]);
    expect(gapIds(makeRepo({ pkg: pkgFor("15"), tsconfig: true }))).toEqual(["nextjs-typegen"]);
    expect(
      gapIds(
        makeRepo({
          pkg: { name: "demo", devDependencies: { next: "^15.5.2" }, scripts: { "type-check": "tsc --noEmit" } },
          tsconfig: true,
        })
      )
    ).toEqual(["nextjs-typegen"]);

    expect(gapIds(makeRepo({ pkg: pkgFor("^15.5.0", "next typegen && tsc --noEmit"), tsconfig: true }))).toEqual([]);
    expect(gapIds(makeRepo({ pkg: pkgFor("^15.5.0") }))).toEqual([]);
    expect(gapIds(makeRepo({ pkg: pkgFor("^15.2.0"), tsconfig: true }))).toEqual([]);
    expect(gapIds(makeRepo({ pkg: pkgFor("14.2.3"), tsconfig: true }))).toEqual([]);
    expect(gapIds(makeRepo({ pkg: { name: "demo", dependencies: { next: "^15.5.0" } }, tsconfig: true }))).toEqual([]);
  });

  it("flags an older CI workflow that runs npm ci before guarding dependency changes", () => {
    expect(gapIds(makeRepo({ pkg: { name: "demo" }, ci: OLD_CI }))).toEqual(["ci-pre-install-guard"]);
    expect(gapIds(makeRepo({ pkg: { name: "demo" }, ci: CURRENT_CI }))).toEqual([]);
    expect(
      gapIds(makeRepo({ pkg: { name: "demo" }, ci: "run: git diff --quiet origin/main -- .github/workflows/potetobuild-ci.yml\n" }))
    ).toEqual([]);
  });

  it("returns needsUpgrade false for a fully upgraded repo and tolerates invalid package.json", () => {
    const current = makeRepo({
      pkg: {
        name: "demo",
        dependencies: { next: "^15.5.0" },
        devDependencies: { potetobuild: "github:0xTropics/potetobuild#v0.4.0" },
        scripts: { typecheck: "next typegen && tsc --noEmit" },
      },
      installed: "0.4.0",
      runtime: CURRENT_RUNTIME,
      ci: CURRENT_CI,
      tsconfig: true,
    });
    expect(readUpgradeFacts(current, "0.4.0")).toEqual({
      currentCliVersion: "0.4.0",
      repoDependencySpec: "github:0xTropics/potetobuild#v0.4.0",
      installedVersion: "0.4.0",
      needsUpgrade: false,
      gaps: [],
    });

    const broken = makeTempDir();
    writeFile(broken, ".verify/feature-map.md", "# Feature map\n");
    writeFile(broken, "package.json", "{ not json");
    expect(readUpgradeFacts(broken, "0.4.0")).toMatchObject({ repoDependencySpec: null, needsUpgrade: false, gaps: [] });
  });
});
