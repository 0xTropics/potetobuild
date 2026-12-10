import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/index.js";

interface StatusJson {
  dir: string;
  stage: string;
  summary: string;
  signals: string[];
  nextStep: string;
  thread: { action: "stay" | "fresh"; detail: string };
  doorWarning: string | null;
  facts: {
    git: { isGitRepo: boolean; hasCommits: boolean; branch: string | null; baseRef: string | null };
    proof: { state: string; grade: string | null; staleFile?: string };
    doors: { classification: string } | null;
  };
}

const tempDirs: string[] = [];

function makeTempDir(prefix = "pb-status-cli-"): string {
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

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

function runCliCaptured(args: string[]): { code: number; stdout: string } {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
    lines.push(String(msg));
  });
  try {
    const code = runCli(args);
    return { code, stdout: lines.join("\n") };
  } finally {
    spy.mockRestore();
  }
}

function statusJson(dir: string, extra: string[] = []): StatusJson {
  const res = runCliCaptured(["status", dir, "--json", ...extra]);
  expect(res.code).toBe(0);
  return JSON.parse(res.stdout) as StatusJson;
}

function writeProof(repo: string, overallStatus: "PASS" | "FAIL", timestamp: Date): string {
  const latestDir = path.join(repo, ".verify", "artifacts", "latest");
  fs.mkdirSync(latestDir, { recursive: true });
  fs.rmSync(path.join(latestDir, "grade.json"), { force: true });
  fs.writeFileSync(
    path.join(latestDir, "proof.json"),
    JSON.stringify({
      version: 1,
      runId: "run-1",
      timestamp: timestamp.toISOString(),
      repoName: "demo",
      overallStatus,
      checks: [{ id: "c1", name: "Flow", kind: "runtime", status: overallStatus }],
      artifacts: [],
    })
  );
  fs.writeFileSync(path.join(latestDir, "proof.md"), `# Verification Proof Bundle (${overallStatus})\n`);
  return latestDir;
}

describe("potetobuild status", () => {
  it("walks a repo through every stage from an empty non-git directory to merged cleanup", () => {
    const repo = makeTempDir();

    const nonGit = statusJson(repo);
    expect(nonGit.stage).toBe("empty-repo");
    expect(nonGit.dir).toBe(repo);
    expect(nonGit.facts.git.isGitRepo).toBe(false);
    expect(nonGit.signals.some((s) => /not a git repository/i.test(s))).toBe(true);

    git(repo, "init", "-b", "main");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");
    const noCommits = statusJson(repo);
    expect(noCommits.stage).toBe("empty-repo");
    expect(noCommits.facts.git).toMatchObject({ isGitRepo: true, hasCommits: false, branch: "main" });

    fs.mkdirSync(path.join(repo, "docs"));
    fs.writeFileSync(path.join(repo, "docs", "PRD.md"), "# Ridgeline Checkout PRD\n");
    const specOnly = statusJson(repo);
    expect(specOnly.stage).toBe("spec-only");
    expect(specOnly.signals.some((s) => s.includes("docs/PRD.md"))).toBe(true);

    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "ridgeline", scripts: {} }));
    const needsBootstrap = statusJson(repo);
    expect(needsBootstrap.stage).toBe("needs-bootstrap");
    expect(needsBootstrap.nextStep).toMatch(/pb-bootstrap/);

    expect(runCliCaptured(["init", repo, "--stack", "node"]).code).toBe(0);
    fs.mkdirSync(path.join(repo, "src"));
    fs.writeFileSync(path.join(repo, "src", "pricing.ts"), "export const total = 1;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "bootstrap");
    const readyForTask = statusJson(repo);
    expect(readyForTask.stage).toBe("ready-for-task");
    expect(readyForTask.thread.action).toBe("fresh");
    expect(readyForTask.doorWarning).toBeNull();

    git(repo, "checkout", "-b", "feat/discount");
    const pricingPath = path.join(repo, "src", "pricing.ts");
    fs.writeFileSync(pricingPath, "export const total = 2;\n");
    const missingProof = statusJson(repo);
    expect(missingProof.stage).toBe("needs-verify");
    expect(missingProof.facts.proof.state).toBe("missing");
    expect(missingProof.facts.git.baseRef).toBe("main");
    expect(missingProof.facts.doors?.classification).toBe("TWO_WAY_DOOR");
    expect(missingProof.thread.action).toBe("stay");

    const proofTime = new Date(Date.now() + 60_000);
    writeProof(repo, "FAIL", proofTime);
    expect(statusJson(repo).facts.proof.state).toBe("failing");
    expect(statusJson(repo).stage).toBe("needs-verify");

    const latestDir = writeProof(repo, "PASS", proofTime);
    const needsGrade = statusJson(repo);
    expect(needsGrade.stage).toBe("needs-grade");
    expect(needsGrade.nextStep).toMatch(/pb-grade/);

    const afterProof = new Date(proofTime.getTime() + 60_000);
    fs.utimesSync(pricingPath, afterProof, afterProof);
    const stale = statusJson(repo);
    expect(stale.stage).toBe("needs-verify");
    expect(stale.facts.proof).toMatchObject({ state: "stale", staleFile: "src/pricing.ts" });
    const beforeProof = new Date(proofTime.getTime() - 120_000);
    fs.utimesSync(pricingPath, beforeProof, beforeProof);

    git(repo, "add", "-A");
    git(repo, "commit", "-m", "discount");
    expect(statusJson(repo).stage).toBe("needs-grade");

    fs.writeFileSync(path.join(latestDir, "grade.json"), JSON.stringify({ verdict: "PASS", grader: "other/model" }));
    const readyForPr = statusJson(repo);
    expect(readyForPr.stage).toBe("ready-for-pr");
    expect(readyForPr.doorWarning).toBeNull();
    expect(readyForPr.nextStep).toContain("feat/discount");

    fs.mkdirSync(path.join(repo, "supabase", "migrations"), { recursive: true });
    fs.writeFileSync(path.join(repo, "supabase", "migrations", "001_init.sql"), "CREATE TABLE t(id int);\n");
    const doorFlagged = statusJson(repo);
    expect(doorFlagged.stage).toBe("ready-for-pr");
    expect(doorFlagged.facts.doors?.classification).toBe("HUMAN_REVIEW_REQUIRED");
    expect(doorFlagged.doorWarning).toContain("one-way-door-approved");
    expect(doorFlagged.doorWarning).toContain("supabase/migrations/001_init.sql");

    const text = runCliCaptured(["status", repo]);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/^Stage: ready-for-pr/m);
    expect(text.stdout).toMatch(/^Next step: /m);
    expect(text.stdout).toMatch(/^Thread: stay in the current thread/m);
    expect(text.stdout).toMatch(/^Warning: .*HUMAN_REVIEW_REQUIRED.*one-way-door-approved/m);

    expect(statusJson(repo, ["--base", "HEAD"]).facts.git.baseRef).toBe("HEAD");
    expect(runCliCaptured(["status", repo, "--base", "nonexistent-ref"]).code).toBe(1);
    expect(runCliCaptured(["status", repo, "--bogus"]).code).toBe(1);

    git(repo, "add", "-A");
    git(repo, "commit", "-m", "migration");
    git(repo, "checkout", "main");
    git(repo, "merge", "--no-ff", "feat/discount", "-m", "Merge feat/discount");
    git(repo, "checkout", "feat/discount");
    const merged = statusJson(repo);
    expect(merged.stage).toBe("merged-cleanup");
    expect(merged.nextStep).toContain("feat/discount");
    expect(merged.thread.action).toBe("fresh");

    git(repo, "checkout", "main");
    expect(statusJson(repo).stage).toBe("ready-for-task");
  });

  it("defaults to the current directory, prints usage on --help, and rejects --base outside git", () => {
    const help = runCliCaptured(["status", "--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("potetobuild status [dir] [--base <ref>] [--json]");

    const nonGit = makeTempDir();
    fs.writeFileSync(path.join(nonGit, "package.json"), "{}\n");
    expect(statusJson(nonGit).stage).toBe("needs-bootstrap");
    expect(runCliCaptured(["status", nonGit, "--base", "main"]).code).toBe(1);

    expect(runCliCaptured(["status", path.join(nonGit, "does-not-exist")]).code).toBe(1);

    const previousCwd = process.cwd();
    process.chdir(nonGit);
    try {
      const cwdStatus = runCliCaptured(["status", "--json"]);
      expect(cwdStatus.code).toBe(0);
      expect((JSON.parse(cwdStatus.stdout) as StatusJson).stage).toBe("needs-bootstrap");
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("detects a linked worktree whose branch was merged", () => {
    const repo = makeTempDir("pb-status-wt-");
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "wt", scripts: {} }));
    expect(runCliCaptured(["init", repo, "--stack", "node"]).code).toBe(0);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "bootstrap");

    const worktree = path.join(makeTempDir("pb-status-wt-linked-"), "feat");
    git(repo, "worktree", "add", "-b", "feat/wt", worktree);
    fs.writeFileSync(path.join(worktree, "note.ts"), "export const n = 1;\n");
    git(worktree, "add", "-A");
    git(worktree, "commit", "-m", "note");
    expect(statusJson(worktree).stage).toBe("needs-verify");

    git(repo, "merge", "--no-ff", "feat/wt", "-m", "Merge feat/wt");
    const merged = statusJson(worktree);
    expect(merged.stage).toBe("merged-cleanup");
    expect(merged.nextStep).toMatch(/worktree/i);
  });
});
