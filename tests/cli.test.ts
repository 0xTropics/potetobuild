import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pb-cli-"): string {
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

describe("potetobuild CLI", () => {
  it("init scaffolds nextjs and node configs cleanly and rejects --help mutations and unknown flags", () => {
    const helpDir = makeTempDir();
    expect(runCli(["init", helpDir, "--help"])).toBe(0);
    expect(fs.readdirSync(helpDir)).toEqual([]);

    const typoDir = makeTempDir();
    expect(runCli(["init", typoDir, "--dryrun"])).toBe(1);
    expect(fs.readdirSync(typoDir)).toEqual([]);

    const nodeRepo = makeTempDir();
    fs.writeFileSync(
      path.join(nodeRepo, "package.json"),
      JSON.stringify({
        name: "node-service",
        scripts: {
          "verify:static": "tsc --noEmit",
          "verify:runtime": "node .verify/runtime.mjs",
        },
      })
    );
    expect(runCli(["init", nodeRepo, "--stack", "node"])).toBe(0);
    const nodeEslint = fs.readFileSync(path.join(nodeRepo, "eslint.potetobuild.mjs"), "utf8");
    expect(nodeEslint).not.toContain("eslint-config-next");
    expect(nodeEslint).toContain("potetobuild/eslint");
    const updatedPkg = JSON.parse(fs.readFileSync(path.join(nodeRepo, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(updatedPkg.scripts["check:doors"]).toBe("potetobuild check-doors");
    expect(updatedPkg.scripts["check:boundaries"]).toBe("potetobuild check-boundaries . --strict-unused");
    expect(updatedPkg.scripts["verify:static"]).toBe("tsc --noEmit");
    expect(runCli(["check-repo", nodeRepo])).toBe(1);
    fs.writeFileSync(
      path.join(nodeRepo, ".verify", "feature-map.md"),
      `# Feature Map\n\n## Feature: Service Health\n- **Reach:** Call GET /healthz.\n- **Proof:** Returns HTTP 200 OK.\n`
    );
    expect(runCli(["check-repo", nodeRepo])).toBe(0);

    const badPkgRepo = makeTempDir();
    fs.writeFileSync(path.join(badPkgRepo, "package.json"), "{ not-valid-json");
    expect(runCli(["init", badPkgRepo, "--stack", "node"])).toBe(1);
    expect(fs.existsSync(path.join(badPkgRepo, ".verify"))).toBe(false);
  });

  it("check-doors detects untracked files inside new directories in git, rejects bad --base, and rejects non-git dirs without --files", () => {
    const nonGitDir = makeTempDir();
    runCli(["init", nonGitDir, "--stack", "nextjs"]);
    expect(runCli(["check-doors", "--cwd", nonGitDir])).toBe(1);

    fs.mkdirSync(path.join(nonGitDir, "src", "client"), { recursive: true });
    fs.writeFileSync(path.join(nonGitDir, "src", "client", "cart.ts"), "export const total = 10;\n");
    expect(runCli(["check-doors", "--cwd", nonGitDir, "--files", "src/client/cart.ts"])).toBe(0);
    expect(runCli(["check-doors", "--cwd", nonGitDir, "--files", "src/client/missing.ts"])).toBe(2);
    expect(
      runCli(["check-doors", "--cwd", nonGitDir, "--files", "supabase/migrations/001_drop.sql"])
    ).toBe(2);

    const gitRepo = makeTempDir("pb-git-");
    execFileSync("git", ["init", "-b", "main"], { cwd: gitRepo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: gitRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: gitRepo });
    runCli(["init", gitRepo, "--stack", "nextjs"]);
    fs.mkdirSync(path.join(gitRepo, "src", "client"), { recursive: true });
    fs.writeFileSync(path.join(gitRepo, "src", "client", "app.ts"), "export const a = 1;\n");
    execFileSync("git", ["add", "-A"], { cwd: gitRepo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: gitRepo });

    expect(runCli(["check-doors", "--cwd", gitRepo, "--base", "nonexistent-ref"])).toBe(1);
    expect(runCli(["check-doors", "--cwd", gitRepo])).toBe(0);

    fs.mkdirSync(path.join(gitRepo, "supabase", "migrations"), { recursive: true });
    fs.writeFileSync(path.join(gitRepo, "supabase", "migrations", "001_init.sql"), "CREATE TABLE t(id int);\n");
    expect(runCli(["check-doors", "--cwd", gitRepo])).toBe(2);

    execFileSync("git", ["add", "-A"], { cwd: gitRepo });
    execFileSync("git", ["commit", "-m", "add migration"], { cwd: gitRepo });
    execFileSync("git", ["mv", "supabase/migrations/001_init.sql", "archive_001.sql"], { cwd: gitRepo });
    expect(runCli(["check-doors", "--cwd", gitRepo])).toBe(2);

    execFileSync("git", ["commit", "-m", "rename migration out"], { cwd: gitRepo });
    expect(runCli(["check-doors", "--cwd", gitRepo, "--base", "HEAD~1"])).toBe(2);

    fs.mkdirSync(path.join(gitRepo, "queries"), { recursive: true });
    fs.writeFileSync(
      path.join(gitRepo, "queries", "cleanup.sql"),
      "--- a/notes\nDROP TABLE users;\n",
      "utf8"
    );
    expect(runCli(["check-doors", "--cwd", gitRepo])).toBe(2);
  });

  it("proof-summary writes proof.md when valid and returns 1 when artifact is missing", () => {
    const runDir = makeTempDir("pb-run-");
    fs.writeFileSync(path.join(runDir, "screen.png"), "PNG_BYTES");
    fs.writeFileSync(
      path.join(runDir, "proof.json"),
      JSON.stringify({
        version: 1,
        runId: "r1",
        timestamp: "2026-12-06T12:00:00Z",
        repoName: "demo",
        overallStatus: "PASS",
        checks: [{ id: "c1", name: "UI flow", kind: "runtime", status: "PASS" }],
        artifacts: [{ label: "UI screenshot", path: "screen.png", kind: "screenshot" }],
      })
    );

    expect(runCli(["proof-summary", "--run-dir", runDir])).toBe(0);
    expect(fs.existsSync(path.join(runDir, "proof.md"))).toBe(true);

    fs.unlinkSync(path.join(runDir, "screen.png"));
    expect(runCli(["proof-summary", "--run-dir", runDir])).toBe(1);
  });

  it("install-skills dry-run succeeds against an isolated home directory", () => {
    const homeDir = makeTempDir("pb-home-");
    const exit = runCli(["install-skills", "--target", "all", "--home", homeDir, "--dry-run"]);
    expect(exit).toBe(0);
    expect(fs.existsSync(path.join(homeDir, ".claude"))).toBe(false);
  });

  it("executes CLI commands properly when invoked through an npm bin symlink", () => {
    const distCli = path.resolve(import.meta.dirname, "../dist/cli/index.js");
    const workDir = makeTempDir("pb-bin-");
    const binDir = path.join(workDir, "node_modules", ".bin");
    fs.mkdirSync(binDir, { recursive: true });
    const binSymlink = path.join(binDir, "potetobuild");
    fs.symlinkSync(distCli, binSymlink);

    const emptyDir = makeTempDir("pb-empty-");
    const repoRes = spawnSync(binSymlink, ["check-repo", emptyDir], { encoding: "utf8" });
    expect(repoRes.status).toBe(1);
    expect(repoRes.stderr).toContain("AGENTS.md");

    runCli(["init", workDir, "--stack", "nextjs"]);
    const doorsRes = spawnSync(
      binSymlink,
      ["check-doors", "--cwd", workDir, "--files", "supabase/migrations/001.sql", "--json"],
      { encoding: "utf8" }
    );
    expect(doorsRes.status).toBe(2);
    const parsed = JSON.parse(doorsRes.stdout) as { classification: string };
    expect(parsed.classification).toBe("HUMAN_REVIEW_REQUIRED");
  });

  it("init composes verify:static, skips eslint.potetobuild.mjs when eslint.config.mjs exists, and starter runtime creates latest Proof Bundle", () => {
    const nextRepo = makeTempDir("pb-init-next-");
    fs.writeFileSync(path.join(nextRepo, "next.config.ts"), "export default {};\n");
    fs.writeFileSync(path.join(nextRepo, "eslint.config.mjs"), "export default [];\n");
    fs.writeFileSync(
      path.join(nextRepo, "package.json"),
      JSON.stringify({
        name: "next-app",
        scripts: {
          typecheck: "tsc --noEmit",
          build: "next build",
          lint: "eslint .",
          test: "vitest run",
        },
      })
    );

    expect(runCli(["init", nextRepo, "--stack", "nextjs"])).toBe(0);
    expect(fs.existsSync(path.join(nextRepo, "eslint.potetobuild.mjs"))).toBe(false);

    const nextPkg = JSON.parse(fs.readFileSync(path.join(nextRepo, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(nextPkg.scripts["verify:static"]).toBe(
      "npm run typecheck && npm run build && npm run lint && npm run check:repo && npm run check:boundaries && npm test"
    );

    const nmDir = path.join(nextRepo, "node_modules");
    fs.mkdirSync(nmDir, { recursive: true });
    fs.symlinkSync(path.resolve(import.meta.dirname, ".."), path.join(nmDir, "potetobuild"));

    const starterRun = spawnSync(process.execPath, [path.join(nextRepo, ".verify", "runtime.mjs")], {
      cwd: nextRepo,
      encoding: "utf8",
    });
    expect(starterRun.status).toBe(1);
    const starterProofPath = path.join(nextRepo, ".verify", "artifacts", "latest", "proof.json");
    expect(fs.existsSync(starterProofPath)).toBe(true);
    const starterProof = JSON.parse(fs.readFileSync(starterProofPath, "utf8")) as { overallStatus: string };
    expect(starterProof.overallStatus).toBe("FAIL");
    expect(runCli(["proof-summary", "--run-dir", path.join(nextRepo, ".verify", "artifacts", "latest")])).toBe(1);

    const dummyTestRepo = makeTempDir("pb-init-dummy-");
    fs.writeFileSync(
      path.join(dummyTestRepo, "package.json"),
      JSON.stringify({
        name: "dummy-node",
        scripts: {
          test: 'echo "Error: no test specified" && exit 1',
        },
      })
    );
    expect(runCli(["init", dummyTestRepo, "--stack", "node"])).toBe(0);
    const dummyPkg = JSON.parse(fs.readFileSync(path.join(dummyTestRepo, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(dummyPkg.scripts["verify:static"]).toBe("npm run check:repo && npm run check:boundaries");
  });

  it("check-doors auto-detects base branch commits without --base and check-boundaries flags unused rules with --strict-unused", () => {
    const gitRepo = makeTempDir("pb-autobase-");
    execFileSync("git", ["init", "-b", "main"], { cwd: gitRepo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: gitRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: gitRepo });
    runCli(["init", gitRepo, "--stack", "nextjs"]);
    fs.mkdirSync(path.join(gitRepo, "src", "client"), { recursive: true });
    fs.writeFileSync(path.join(gitRepo, "src", "client", "home.ts"), "export const h = 1;\n");
    execFileSync("git", ["add", "-A"], { cwd: gitRepo });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: gitRepo });

    expect(runCli(["check-doors", "--cwd", gitRepo])).toBe(0);

    execFileSync("git", ["checkout", "-b", "feat/drop-migration"], { cwd: gitRepo });
    fs.mkdirSync(path.join(gitRepo, "supabase", "migrations"), { recursive: true });
    fs.writeFileSync(path.join(gitRepo, "supabase", "migrations", "002_drop.sql"), "DROP TABLE t;\n");
    execFileSync("git", ["add", "-A"], { cwd: gitRepo });
    execFileSync("git", ["commit", "-m", "committed migration"], { cwd: gitRepo });

    const capturedLogs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      capturedLogs.push(String(msg));
    });
    let autoBaseCode = -1;
    try {
      autoBaseCode = runCli(["check-doors", "--cwd", gitRepo, "--json"]);
    } finally {
      logSpy.mockRestore();
    }
    expect(autoBaseCode).toBe(2);
    const autoBaseJson = JSON.parse(capturedLogs.join("\n")) as { classification: string; baseRef?: string };
    expect(autoBaseJson.classification).toBe("HUMAN_REVIEW_REQUIRED");
    expect(autoBaseJson.baseRef).toBe("main");

    const deadRuleRepo = makeTempDir("pb-strict-unused-");
    fs.mkdirSync(path.join(deadRuleRepo, "src", "client"), { recursive: true });
    fs.mkdirSync(path.join(deadRuleRepo, "src", "server"), { recursive: true });
    fs.mkdirSync(path.join(deadRuleRepo, ".verify"), { recursive: true });
    fs.writeFileSync(path.join(deadRuleRepo, "src", "client", "a.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(deadRuleRepo, "src", "server", "db.ts"), "export const db = 1;\n");
    fs.writeFileSync(
      path.join(deadRuleRepo, ".verify", "boundaries.json"),
      JSON.stringify({
        version: 1,
        include: ["src/**/*.ts"],
        rules: [
          {
            id: "dead-rule",
            from: "src/app/(missing)/**",
            disallow: ["src/server/**"],
            message: "Dead rule",
          },
        ],
      })
    );

    const warnLogs: string[] = [];
    const warnSpy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      warnLogs.push(String(msg));
    });
    let warnCode = -1;
    try {
      warnCode = runCli(["check-boundaries", deadRuleRepo, "--json"]);
    } finally {
      warnSpy.mockRestore();
    }
    expect(warnCode).toBe(0);
    const warnJson = JSON.parse(warnLogs.join("\n")) as { warnings: string[]; ruleStats: Array<{ matchedFiles: number }> };
    expect(warnJson.warnings.length).toBe(1);
    expect(warnJson.ruleStats[0]?.matchedFiles).toBe(0);

    expect(runCli(["check-boundaries", deadRuleRepo, "--strict-unused"])).toBe(1);

    const ciTemplate = fs.readFileSync(
      path.resolve(import.meta.dirname, "../templates/github/potetobuild-ci.yml"),
      "utf8"
    );
    expect(ciTemplate).toContain("# Prerequisite: install potetobuild as a git or local devDependency in this repo");
    expect(ciTemplate).toContain("permissions:");
    expect(ciTemplate).toContain("contents: read");
    expect(ciTemplate).toContain("$RUNNER_TEMP/doors.json");
    expect(ciTemplate).toContain("BASE_REF: ${{ github.base_ref }}");
    expect(ciTemplate).toContain('origin/${BASE_REF}:.verify/one-way-doors.yml');
    expect(ciTemplate).toContain("node node_modules/potetobuild/dist/cli/index.js check-doors");
    expect(ciTemplate).toContain(
      'git diff --quiet "origin/${BASE_REF}...HEAD" -- package.json package-lock.json pnpm-lock.yaml yarn.lock .npmrc .github/workflows/potetobuild-ci.yml'
    );
    const guardIdx = ciTemplate.indexOf("Guard dependency and CI one-way doors");
    const npmCiIdx = ciTemplate.indexOf("- run: npm ci");
    const classifyIdx = ciTemplate.indexOf("Classify one-way doors");
    const verifyStaticIdx = ciTemplate.indexOf("- run: npm run verify:static");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeLessThan(npmCiIdx);
    expect(npmCiIdx).toBeLessThan(classifyIdx);
    expect(classifyIdx).toBeLessThan(verifyStaticIdx);
  });

  it("handles .gitignore creation/appending, install notes, eslint.config.cts, and clean starter doors", () => {
    const repoWithGitignore = makeTempDir("pb-gitignore-");
    fs.writeFileSync(path.join(repoWithGitignore, ".gitignore"), "node_modules\n.next");
    fs.writeFileSync(path.join(repoWithGitignore, "eslint.config.cts"), "module.exports = [];\n");
    fs.writeFileSync(
      path.join(repoWithGitignore, "package.json"),
      JSON.stringify({ name: "cts-app", scripts: {} })
    );

    const dryLogs: string[] = [];
    const drySpy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      dryLogs.push(String(msg));
    });
    try {
      expect(runCli(["init", repoWithGitignore, "--stack", "nextjs", "--dry-run", "--json"])).toBe(0);
    } finally {
      drySpy.mockRestore();
    }
    const dryJson = JSON.parse(dryLogs.join("\n")) as {
      files: Array<{ file: string; status: string }>;
      notes?: string[];
    };
    expect(dryJson.files.find((f) => f.file === ".gitignore")?.status).toBe("would-update");
    expect(fs.readFileSync(path.join(repoWithGitignore, ".gitignore"), "utf8")).toBe("node_modules\n.next");
    expect(dryJson.notes?.some((n) => n.includes("eslint.config.cts"))).toBe(true);
    expect(dryJson.notes?.some((n) => n.includes("github:0xTropics/potetobuild"))).toBe(true);
    expect(dryJson.notes?.some((n) => n.includes("intentionally strict templates"))).toBe(true);
    expect(dryJson.notes?.some((n) => /`npm install -D potetobuild`/.test(n))).toBe(false);

    expect(runCli(["init", repoWithGitignore, "--stack", "nextjs"])).toBe(0);
    expect(fs.existsSync(path.join(repoWithGitignore, "eslint.potetobuild.mjs"))).toBe(false);
    expect(fs.readFileSync(path.join(repoWithGitignore, ".gitignore"), "utf8")).toBe(
      "node_modules\n.next\n.verify/artifacts/\n"
    );

    const secondLogs: string[] = [];
    const secondSpy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      secondLogs.push(String(msg));
    });
    try {
      expect(runCli(["init", repoWithGitignore, "--stack", "nextjs", "--json"])).toBe(0);
    } finally {
      secondSpy.mockRestore();
    }
    const secondJson = JSON.parse(secondLogs.join("\n")) as { files: Array<{ file: string; status: string }> };
    expect(secondJson.files.find((f) => f.file === ".gitignore")?.status).toBe("skipped");

    const globGitignoreRepo = makeTempDir("pb-gitignore-glob-");
    fs.writeFileSync(path.join(globGitignoreRepo, ".gitignore"), ".verify/artifacts/**\n");
    const globLogs: string[] = [];
    const globSpy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      globLogs.push(String(msg));
    });
    try {
      expect(runCli(["init", globGitignoreRepo, "--stack", "generic", "--json"])).toBe(0);
    } finally {
      globSpy.mockRestore();
    }
    const globJson = JSON.parse(globLogs.join("\n")) as { files: Array<{ file: string; status: string }> };
    expect(globJson.files.find((f) => f.file === ".gitignore")?.status).toBe("skipped");
    expect(fs.readFileSync(path.join(globGitignoreRepo, ".gitignore"), "utf8")).toBe(".verify/artifacts/**\n");

    const installedGitRepo = makeTempDir("pb-starter-clean-");
    execFileSync("git", ["init", "-b", "main"], { cwd: installedGitRepo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: installedGitRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: installedGitRepo });
    fs.writeFileSync(
      path.join(installedGitRepo, "package.json"),
      JSON.stringify({ name: "installed-app", devDependencies: { potetobuild: "0.1.0" }, scripts: {} })
    );

    const initLogs: string[] = [];
    const initSpy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      initLogs.push(String(msg));
    });
    try {
      expect(runCli(["init", installedGitRepo, "--stack", "nextjs", "--json"])).toBe(0);
    } finally {
      initSpy.mockRestore();
    }
    const initJson = JSON.parse(initLogs.join("\n")) as { notes?: string[] };
    expect((initJson.notes ?? []).some((n) => n.includes("github:0xTropics/potetobuild"))).toBe(false);

    fs.mkdirSync(path.join(installedGitRepo, "src", "components"), { recursive: true });
    fs.writeFileSync(
      path.join(installedGitRepo, "src", "components", "Table.tsx"),
      `export function Table() { return <div className="truncate table w-full">Ok</div>; }\n`
    );
    execFileSync("git", ["add", "-A"], { cwd: installedGitRepo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: installedGitRepo });

    const nmDir = path.join(installedGitRepo, "node_modules");
    fs.mkdirSync(nmDir, { recursive: true });
    fs.symlinkSync(path.resolve(import.meta.dirname, ".."), path.join(nmDir, "potetobuild"));
    const starterRun = spawnSync(process.execPath, [path.join(installedGitRepo, ".verify", "runtime.mjs")], {
      cwd: installedGitRepo,
      encoding: "utf8",
    });
    expect(starterRun.status).toBe(1);
    const starterBundle = JSON.parse(
      fs.readFileSync(path.join(installedGitRepo, ".verify", "artifacts", "latest", "proof.json"), "utf8")
    ) as { overallStatus: string; doorsStatus?: string; repoName: string };
    expect(starterBundle.overallStatus).toBe("FAIL");
    expect(starterBundle.doorsStatus).toBe("TWO_WAY_DOOR");
    expect(starterBundle.repoName).toBe("installed-app");

    expect(
      runCli([
        "check-doors",
        "--cwd",
        installedGitRepo,
        "--files",
        "src/lib/stripe/client.ts,src/app/api/webhooks/stripe/route.ts,src/lib/billing/plan.ts,next.config.ts",
      ])
    ).toBe(2);

    fs.writeFileSync(
      path.join(installedGitRepo, "src", "components", "Table.tsx"),
      `export function Table() { return <div className="truncate table w-full text-sm">Updated</div>; }\n`
    );
    expect(runCli(["check-doors", "--cwd", installedGitRepo])).toBe(0);

    fs.mkdirSync(path.join(installedGitRepo, "src", "db"), { recursive: true });
    fs.writeFileSync(
      path.join(installedGitRepo, "src", "db", "reset.ts"),
      `export const q = "DROP TABLE users;";\n`
    );
    expect(runCli(["check-doors", "--cwd", installedGitRepo])).toBe(2);
    fs.rmSync(path.join(installedGitRepo, "src", "db", "reset.ts"));

    fs.writeFileSync(
      path.join(installedGitRepo, "src", "db", "lower.ts"),
      `export const q = "drop table users";\n`
    );
    expect(runCli(["check-doors", "--cwd", installedGitRepo])).toBe(2);
    fs.rmSync(path.join(installedGitRepo, "src", "db", "lower.ts"));

    fs.mkdirSync(path.join(installedGitRepo, "app", "api", "cleanup"), { recursive: true });
    fs.writeFileSync(
      path.join(installedGitRepo, "app", "api", "cleanup", "route.mts"),
      "export function drop(t: string) { return `DROP TABLE ${t}`; }\n"
    );
    expect(runCli(["check-doors", "--cwd", installedGitRepo])).toBe(2);
  });

  it("handles case-insensitive PR templates, master branches, legacy ESLint, dry-run status names, and AGENTS/Playwright warnings", () => {
    const legacyRepo = makeTempDir("pb-master-legacy-");
    execFileSync("git", ["init", "-b", "master"], { cwd: legacyRepo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: legacyRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: legacyRepo });
    fs.mkdirSync(path.join(legacyRepo, ".github"), { recursive: true });
    fs.writeFileSync(path.join(legacyRepo, ".github", "PULL_REQUEST_TEMPLATE.md"), "# Existing PR Template\n");
    fs.writeFileSync(path.join(legacyRepo, ".eslintrc.json"), JSON.stringify({ root: true }));
    fs.writeFileSync(path.join(legacyRepo, "next.config.ts"), "export default {};\n");
    fs.writeFileSync(path.join(legacyRepo, "tsconfig.json"), JSON.stringify({ compilerOptions: {} }));
    fs.writeFileSync(
      path.join(legacyRepo, "AGENTS.md"),
      Array.from({ length: 130 }, (_, i) => `Line ${i + 1}`).join("\n") + "\n"
    );
    fs.writeFileSync(
      path.join(legacyRepo, "package.json"),
      JSON.stringify({ name: "legacy-next", devDependencies: { potetobuild: "0.1.0", eslint: "^8.57.1" }, scripts: {} })
    );

    const dryLogs: string[] = [];
    const drySpy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      dryLogs.push(String(msg));
    });
    try {
      expect(runCli(["init", legacyRepo, "--dry-run", "--json"])).toBe(0);
    } finally {
      drySpy.mockRestore();
    }
    const dryJson = JSON.parse(dryLogs.join("\n")) as {
      files: Array<{ file: string; status: string }>;
      notes?: string[];
    };
    expect(dryJson.files.find((f) => f.file === ".verify/boundaries.json")?.status).toBe("would-create");
    expect(dryJson.files.find((f) => f.file === ".gitignore")?.status).toBe("would-create");
    expect(dryJson.files.find((f) => f.file === ".github/pull_request_template.md")).toBeUndefined();
    expect(dryJson.notes?.some((n) => n.includes("PULL_REQUEST_TEMPLATE.md"))).toBe(true);
    expect(dryJson.notes?.some((n) => /legacy ESLint/i.test(n))).toBe(true);
    expect(dryJson.notes?.some((n) => /AGENTS\.md has 130 lines/i.test(n))).toBe(true);
    expect(dryJson.notes?.some((n) => /typecheck/i.test(n))).toBe(true);
    expect(dryJson.notes?.some((n) => /playwright/i.test(n))).toBe(true);

    expect(runCli(["init", legacyRepo])).toBe(0);
    expect(fs.existsSync(path.join(legacyRepo, ".github", "pull_request_template.md"))).toBe(false);
    expect(fs.existsSync(path.join(legacyRepo, "eslint.potetobuild.mjs"))).toBe(false);
    const ciYml = fs.readFileSync(path.join(legacyRepo, ".github", "workflows", "potetobuild-ci.yml"), "utf8");
    expect(ciYml).toContain("branches: [master]");
  });

  it("detects knip in init, flags knip.json in starter doors, and records doorsReasons in starter runtime", () => {
    const withKnipDep = makeTempDir("pb-knip-dep-");
    fs.writeFileSync(
      path.join(withKnipDep, "package.json"),
      JSON.stringify({
        name: "with-knip-dep",
        devDependencies: { potetobuild: "0.2.0", knip: "^6.53.0" },
        scripts: { typecheck: "tsc --noEmit", lint: "eslint ." },
      })
    );
    const depLogs: string[] = [];
    const depSpy = vi.spyOn(console, "log").mockImplementation((m: unknown) => depLogs.push(String(m)));
    try {
      expect(runCli(["init", withKnipDep, "--stack", "node", "--json"])).toBe(0);
    } finally {
      depSpy.mockRestore();
    }
    const depInit = JSON.parse(depLogs.join("\n")) as { notes?: string[] };
    expect((depInit.notes ?? []).some((n) => /check:deadcode|knip/i.test(n))).toBe(false);
    const depPkg = JSON.parse(fs.readFileSync(path.join(withKnipDep, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(depPkg.scripts["check:deadcode"]).toBe("knip");
    expect(depPkg.scripts["verify:static"]).toBe(
      "npm run typecheck && npm run lint && npm run check:deadcode && npm run check:repo && npm run check:boundaries"
    );

    const repeatDepLogs: string[] = [];
    const repeatDepSpy = vi.spyOn(console, "log").mockImplementation((m: unknown) => repeatDepLogs.push(String(m)));
    try {
      expect(runCli(["init", withKnipDep, "--stack", "node", "--json"])).toBe(0);
    } finally {
      repeatDepSpy.mockRestore();
    }
    const repeatDepInit = JSON.parse(repeatDepLogs.join("\n")) as { files: Array<{ file: string; status: string }> };
    expect(repeatDepInit.files.find((f) => f.file === "package.json")?.status).toBe("skipped");
    const repeatDepPkg = JSON.parse(fs.readFileSync(path.join(withKnipDep, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(repeatDepPkg.scripts["check:deadcode"]).toBe("knip");
    expect(repeatDepPkg.scripts["verify:static"]).toBe(depPkg.scripts["verify:static"]);

    const emptyDeadcodeRepo = makeTempDir("pb-empty-deadcode-");
    fs.writeFileSync(
      path.join(emptyDeadcodeRepo, "package.json"),
      JSON.stringify({
        name: "empty-deadcode",
        devDependencies: { potetobuild: "0.2.0", knip: "^6.53.0" },
        scripts: { typecheck: "tsc --noEmit", "check:deadcode": "" },
      })
    );
    expect(runCli(["init", emptyDeadcodeRepo, "--stack", "node"])).toBe(0);
    const emptyDeadcodePkg = JSON.parse(fs.readFileSync(path.join(emptyDeadcodeRepo, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(emptyDeadcodePkg.scripts["check:deadcode"]).toBe("");
    expect(emptyDeadcodePkg.scripts["verify:static"]).toBe(
      "npm run typecheck && npm run check:repo && npm run check:boundaries"
    );

    const withKnipScript = makeTempDir("pb-knip-script-");
    fs.writeFileSync(
      path.join(withKnipScript, "package.json"),
      JSON.stringify({
        name: "with-knip-script",
        devDependencies: { potetobuild: "0.2.0" },
        scripts: { typecheck: "tsc --noEmit", knip: "knip" },
      })
    );
    const scriptLogs: string[] = [];
    const scriptSpy = vi.spyOn(console, "log").mockImplementation((m: unknown) => scriptLogs.push(String(m)));
    try {
      expect(runCli(["init", withKnipScript, "--stack", "node", "--json"])).toBe(0);
    } finally {
      scriptSpy.mockRestore();
    }
    const scriptInit = JSON.parse(scriptLogs.join("\n")) as { notes?: string[] };
    expect((scriptInit.notes ?? []).some((n) => /check:deadcode|knip/i.test(n))).toBe(false);
    const scriptPkg = JSON.parse(fs.readFileSync(path.join(withKnipScript, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(scriptPkg.scripts["check:deadcode"]).toBeUndefined();
    expect(scriptPkg.scripts["verify:static"]).toBe(
      "npm run typecheck && npm run knip && npm run check:repo && npm run check:boundaries"
    );

    const noKnip = makeTempDir("pb-no-knip-");
    fs.writeFileSync(
      path.join(noKnip, "package.json"),
      JSON.stringify({
        name: "no-knip",
        devDependencies: { potetobuild: "0.2.0" },
        scripts: { typecheck: "tsc --noEmit" },
      })
    );
    const noKnipLogs: string[] = [];
    const noKnipSpy = vi.spyOn(console, "log").mockImplementation((m: unknown) => noKnipLogs.push(String(m)));
    try {
      expect(runCli(["init", noKnip, "--stack", "node", "--json"])).toBe(0);
    } finally {
      noKnipSpy.mockRestore();
    }
    const noKnipInit = JSON.parse(noKnipLogs.join("\n")) as { notes?: string[] };
    expect((noKnipInit.notes ?? []).some((n) => /knip/i.test(n) && /check:deadcode/.test(n))).toBe(true);
    const noKnipPkg = JSON.parse(fs.readFileSync(path.join(noKnip, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(noKnipPkg.scripts["check:deadcode"]).toBeUndefined();
    expect(noKnipPkg.scripts["verify:static"]).toBe("npm run typecheck && npm run check:repo && npm run check:boundaries");

    expect(runCli(["check-doors", "--cwd", noKnip, "--files", "knip.json"])).toBe(2);

    execFileSync("git", ["init", "-b", "main"], { cwd: noKnip });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: noKnip });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: noKnip });
    execFileSync("git", ["add", "-A"], { cwd: noKnip });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: noKnip });
    fs.mkdirSync(path.join(noKnip, "supabase", "migrations"), { recursive: true });
    fs.writeFileSync(path.join(noKnip, "supabase", "migrations", "001.sql"), "CREATE TABLE demo (id int);\n");

    const nmDir = path.join(noKnip, "node_modules");
    fs.mkdirSync(nmDir, { recursive: true });
    fs.symlinkSync(path.resolve(import.meta.dirname, ".."), path.join(nmDir, "potetobuild"));
    const starterRun = spawnSync(process.execPath, [path.join(noKnip, ".verify", "runtime.mjs")], {
      cwd: noKnip,
      encoding: "utf8",
    });
    expect(starterRun.status).toBe(1);
    const starterJson = JSON.parse(
      fs.readFileSync(path.join(noKnip, ".verify", "artifacts", "latest", "proof.json"), "utf8")
    ) as { doorsStatus?: string; doorsReasons?: string[] };
    expect(starterJson.doorsStatus).toBe("HUMAN_REVIEW_REQUIRED");
    expect(starterJson.doorsReasons?.some((r) => r.includes("supabase/migrations/001.sql"))).toBe(true);
  });

  it("init wires next typegen into the Next.js typecheck script without clobbering custom scripts", () => {
    const NEXT_TYPECHECK = "next typegen && tsc --noEmit";
    const initNext = (
      pkg: Record<string, unknown>,
      options: { tsconfig?: boolean; args?: string[] } = {}
    ): { scripts: Record<string, string>; notes: string[]; packageStatus?: string } => {
      const dir = makeTempDir("pb-next-typecheck-");
      fs.writeFileSync(path.join(dir, "next.config.ts"), "export default {};\n");
      if (options.tsconfig !== false) {
        fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: {} }));
      }
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "next-app", ...pkg }));
      const logs: string[] = [];
      const spy = vi.spyOn(console, "log").mockImplementation((m: unknown) => logs.push(String(m)));
      try {
        expect(runCli(["init", dir, "--json", ...(options.args ?? [])])).toBe(0);
      } finally {
        spy.mockRestore();
      }
      const out = JSON.parse(logs.join("\n")) as {
        stack: string;
        notes?: string[];
        files: Array<{ file: string; status: string }>;
      };
      expect(out.stack).toBe("nextjs");
      const written = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as {
        scripts?: Record<string, string>;
      };
      return {
        scripts: written.scripts ?? {},
        notes: out.notes ?? [],
        packageStatus: out.files.find((f) => f.file === "package.json")?.status,
      };
    };

    const missing = initNext({ dependencies: { next: "16.0.1" }, scripts: { build: "next build" } });
    expect(missing.scripts.typecheck).toBe(NEXT_TYPECHECK);
    expect(missing.scripts["verify:static"]).toBe(
      "npm run typecheck && npm run build && npm run check:repo && npm run check:boundaries"
    );
    expect(missing.notes.some((n) => n.includes(NEXT_TYPECHECK) && n.includes("next-env.d.ts"))).toBe(true);

    const plain = initNext({ dependencies: { next: "^15.5.0" }, scripts: { typecheck: "tsc --noEmit" } });
    expect(plain.scripts.typecheck).toBe(NEXT_TYPECHECK);

    const plainAltKey = initNext({ scripts: { "type-check": " tsc  --noEmit " } });
    expect(plainAltKey.scripts["type-check"]).toBe(NEXT_TYPECHECK);
    expect(plainAltKey.scripts.typecheck).toBeUndefined();
    expect(plainAltKey.scripts["verify:static"]).toMatch(/^npm run type-check && /);

    const custom = "tsc --noEmit -p tsconfig.app.json && tsc --noEmit -p tsconfig.node.json";
    const preserved = initNext({ scripts: { typecheck: custom } });
    expect(preserved.scripts.typecheck).toBe(custom);
    expect(preserved.notes.some((n) => n.includes("next typegen") && /custom/i.test(n))).toBe(true);

    const forced = initNext({ scripts: { typecheck: custom } }, { args: ["--force"] });
    expect(forced.scripts.typecheck).toBe(custom);

    const alreadyWired = initNext({ scripts: { typecheck: "next typegen && tsc --noEmit --pretty" } });
    expect(alreadyWired.scripts.typecheck).toBe("next typegen && tsc --noEmit --pretty");
    expect(alreadyWired.notes.some((n) => n.includes("next typegen"))).toBe(false);

    const oldNext = initNext({ dependencies: { next: "14.2.3" }, scripts: { typecheck: "tsc --noEmit" } });
    expect(oldNext.scripts.typecheck).toBe("tsc --noEmit");
    expect(oldNext.notes.some((n) => n.includes("next typegen") && n.includes("15.5"))).toBe(true);

    for (const spec of ["15.2.3", "~15.4.0", ">=14 <15"]) {
      const belowTypegen = initNext({ dependencies: { next: spec }, scripts: { typecheck: "tsc --noEmit" } });
      expect(belowTypegen.scripts.typecheck, spec).toBe("tsc --noEmit");
      expect(belowTypegen.notes.some((n) => n.includes("next typegen") && n.includes("15.5")), spec).toBe(true);
    }

    const openRange = initNext({ dependencies: { next: "^15" }, scripts: { typecheck: "tsc --noEmit" } });
    expect(openRange.scripts.typecheck).toBe(NEXT_TYPECHECK);

    const oldNextNoScript = initNext({ dependencies: { next: "15.2.3" }, scripts: { build: "next build" } });
    expect(oldNextNoScript.scripts.typecheck).toBeUndefined();
    expect(oldNextNoScript.notes.some((n) => n.includes("left as is"))).toBe(false);
    expect(oldNextNoScript.notes.some((n) => n.includes("Found tsconfig.json without a 'typecheck'"))).toBe(true);

    const javascriptOnly = initNext({ scripts: { build: "next build" } }, { tsconfig: false });
    expect(javascriptOnly.scripts.typecheck).toBeUndefined();

    const dryRun = initNext({ scripts: { typecheck: "tsc --noEmit" } }, { args: ["--dry-run"] });
    expect(dryRun.scripts.typecheck).toBe("tsc --noEmit");
    expect(dryRun.packageStatus).toBe("would-update");

    const nodeRepo = makeTempDir("pb-node-typecheck-");
    fs.writeFileSync(path.join(nodeRepo, "tsconfig.json"), JSON.stringify({ compilerOptions: {} }));
    fs.writeFileSync(
      path.join(nodeRepo, "package.json"),
      JSON.stringify({ name: "node-app", scripts: { typecheck: "tsc --noEmit" } })
    );
    expect(runCli(["init", nodeRepo, "--stack", "node"])).toBe(0);
    const nodePkg = JSON.parse(fs.readFileSync(path.join(nodeRepo, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(nodePkg.scripts.typecheck).toBe("tsc --noEmit");

    const bootstrapSkill = fs.readFileSync(
      path.resolve(import.meta.dirname, "../skills/pb-bootstrap/SKILL.md"),
      "utf8"
    );
    expect(bootstrapSkill).toContain(NEXT_TYPECHECK);
  });

  it("init writes a starter runtime that guards the env, lists and filters flows, and records partial runs", () => {
    const repo = makeTempDir("pb-starter-flows-");
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "flow-app", scripts: {} }));
    expect(runCli(["init", repo, "--stack", "node"])).toBe(0);

    const runtimePath = path.join(repo, ".verify", "runtime.mjs");
    const starter = fs.readFileSync(runtimePath, "utf8");
    expect(starter).toMatch(
      /import \{ assertSafeRuntimeEnv, createProofRun, parseRuntimeArgs, selectRuntimeFlows \} from "potetobuild\/verify";/
    );
    expect(starter).toContain("assertSafeRuntimeEnv()");
    expect(starter).toContain("const flows = [];");

    fs.mkdirSync(path.join(repo, "node_modules"), { recursive: true });
    fs.symlinkSync(path.resolve(import.meta.dirname, ".."), path.join(repo, "node_modules", "potetobuild"));
    const latestProof = path.join(repo, ".verify", "artifacts", "latest", "proof.json");
    const cleanEnv = { PATH: process.env.PATH ?? "" };
    const runStarter = (args: string[], extraEnv: Record<string, string> = {}) =>
      spawnSync(process.execPath, [runtimePath, ...args], { cwd: repo, encoding: "utf8", env: { ...cleanEnv, ...extraEnv } });

    const listed = runStarter(["--list-flows"]);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toMatch(/no runtime flows are configured/i);
    expect(fs.existsSync(latestProof)).toBe(false);

    const unknown = runStarter(["--flow", "checkout"]);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/no flows are configured/i);
    expect(fs.existsSync(latestProof)).toBe(false);

    const unsafe = runStarter([], {
      DATABASE_URL: "postgres://adminuser:hunter2pass@db.example.com/app",
      STRIPE_SECRET_KEY: "sk_live_SUPERSECRET",
    });
    expect(unsafe.status).toBe(1);
    expect(unsafe.stderr).toContain("DATABASE_URL");
    expect(unsafe.stderr).toContain("STRIPE_SECRET_KEY");
    for (const secret of ["hunter2pass", "SUPERSECRET", "adminuser"]) {
      expect(unsafe.stdout + unsafe.stderr).not.toContain(secret);
    }
    expect(fs.existsSync(latestProof)).toBe(false);

    const unconfigured = runStarter([]);
    expect(unconfigured.status).toBe(1);
    const unconfiguredProof = JSON.parse(fs.readFileSync(latestProof, "utf8")) as {
      overallStatus: string;
      checks: Array<{ id: string }>;
      filteredFlows?: string[];
    };
    expect(unconfiguredProof.overallStatus).toBe("FAIL");
    expect(unconfiguredProof.checks.map((c) => c.id)).toEqual(["starter-unconfigured"]);
    expect(unconfiguredProof.filteredFlows).toBeUndefined();

    fs.writeFileSync(
      runtimePath,
      starter.replace(
        "const flows = [];",
        `const flows = [
  { id: "home", name: "Home page", run: async (proofRun) => proofRun.addCheck({ id: "home", name: "Home", kind: "runtime", status: "PASS" }) },
  { id: "checkout", name: "Checkout", run: async (proofRun) => proofRun.addCheck({ id: "checkout", name: "Checkout", kind: "runtime", status: "PASS" }) },
];`
      )
    );

    const listedConfigured = runStarter(["--list-flows"]);
    expect(listedConfigured.status).toBe(0);
    expect(listedConfigured.stdout).toContain("home");
    expect(listedConfigured.stdout).toContain("checkout");

    const partial = runStarter(["--flow", "checkout"]);
    expect(partial.status).toBe(0);
    const partialProof = JSON.parse(fs.readFileSync(latestProof, "utf8")) as {
      overallStatus: string;
      checks: Array<{ id: string }>;
      filteredFlows?: string[];
    };
    expect(partialProof.overallStatus).toBe("PASS");
    expect(partialProof.checks.map((c) => c.id)).toEqual(["checkout"]);
    expect(partialProof.filteredFlows).toEqual(["checkout"]);
    expect(fs.readFileSync(path.join(repo, ".verify", "artifacts", "latest", "proof.md"), "utf8")).toContain(
      "PARTIAL RUN"
    );

    const full = runStarter([]);
    expect(full.status).toBe(0);
    const fullProof = JSON.parse(fs.readFileSync(latestProof, "utf8")) as {
      checks: Array<{ id: string }>;
      filteredFlows?: string[];
    };
    expect(fullProof.checks.map((c) => c.id)).toEqual(["home", "checkout"]);
    expect(fullProof.filteredFlows).toBeUndefined();
  });
});
