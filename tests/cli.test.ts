import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
    expect(updatedPkg.scripts["verify:static"]).toBe("tsc --noEmit");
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
});
