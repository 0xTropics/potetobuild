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
    git: {
      isGitRepo: boolean;
      hasCommits: boolean;
      branch: string | null;
      baseRef: string | null;
      upstreamGone: boolean;
      commitsAhead: number;
      commitsBehind: number;
      workInBase: boolean;
    };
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

function setWorkTimes(repo: string, when: Date): void {
  const visit = (target: string): void => {
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "artifacts") continue;
      const full = path.join(target, entry.name);
      if (entry.isDirectory()) visit(full);
      fs.utimesSync(full, when, when);
    }
  };
  visit(repo);
}

function initBootstrappedRepo(prefix: string): string {
  const repo = makeTempDir(prefix);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "demo", scripts: {} }));
  expect(runCliCaptured(["init", repo, "--stack", "node"]).code).toBe(0);
  fs.mkdirSync(path.join(repo, "src"));
  fs.writeFileSync(path.join(repo, "src", "config.ts"), "export const ENABLE_DISCOUNT = false;\n");
  fs.writeFileSync(path.join(repo, "src", "checkout.ts"), "export const total = 1;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "bootstrap");
  return repo;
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

    const started = Date.now();
    const workTime = new Date(started - 300_000);
    const proofTime = new Date(started - 200_000);
    setWorkTimes(repo, workTime);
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
    fs.utimesSync(pricingPath, workTime, workTime);

    git(repo, "add", "-A");
    git(repo, "commit", "-m", "discount");
    expect(statusJson(repo).stage).toBe("needs-grade");

    const gradePath = path.join(latestDir, "grade.json");
    fs.writeFileSync(gradePath, JSON.stringify({ verdict: "PASS", grader: "other/model" }));
    const firstGradeTime = new Date(started - 190_000);
    fs.utimesSync(gradePath, firstGradeTime, firstGradeTime);
    const readyForPr = statusJson(repo);
    expect(readyForPr.stage).toBe("ready-for-pr");
    expect(readyForPr.doorWarning).toBeNull();
    expect(readyForPr.nextStep).toContain("feat/discount");

    fs.mkdirSync(path.join(repo, "supabase", "migrations"), { recursive: true });
    fs.writeFileSync(path.join(repo, "supabase", "migrations", "001_init.sql"), "CREATE TABLE t(id int);\n");
    const unverifiedMigration = statusJson(repo);
    expect(unverifiedMigration.stage).toBe("needs-verify");
    expect(unverifiedMigration.facts.proof).toMatchObject({
      state: "stale",
      staleFile: "supabase/migrations/001_init.sql",
    });
    expect(unverifiedMigration.doorWarning).toContain("one-way-door-approved");

    setWorkTimes(repo, new Date(started - 150_000));
    writeProof(repo, "PASS", new Date(started - 100_000));
    const regrade = statusJson(repo);
    expect(regrade.stage).toBe("needs-grade");
    expect(regrade.facts.proof.grade).toBeNull();

    fs.writeFileSync(gradePath, JSON.stringify({ verdict: "PASS", grader: "other/model" }));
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

  it("does not recommend cleanup for a closed-unmerged branch or an unstarted branch, but does after a squash merge", () => {
    const repo = initBootstrappedRepo("pb-status-remote-");
    const origin = path.join(makeTempDir("pb-status-origin-"), "origin.git");
    git(repo, "init", "--bare", origin);
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-u", "origin", "main");

    git(repo, "checkout", "-b", "feat/closed");
    fs.writeFileSync(path.join(repo, "src", "unmerged.ts"), "export const unmerged = true;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "unmerged work");
    git(repo, "push", "-u", "origin", "feat/closed");
    git(repo, "push", "origin", "--delete", "feat/closed");

    const closed = statusJson(repo);
    expect(closed.facts.git).toMatchObject({ upstreamGone: true, commitsAhead: 1, workInBase: false });
    expect(closed.stage).toBe("needs-verify");
    expect(closed.nextStep).not.toMatch(/delete/i);
    expect(closed.signals.some((s) => /do not delete/i.test(s))).toBe(true);

    git(repo, "checkout", "main");
    git(repo, "merge", "--squash", "feat/closed");
    git(repo, "commit", "-m", "squash feat/closed");
    git(repo, "push", "origin", "main");
    git(repo, "checkout", "feat/closed");
    const squashed = statusJson(repo);
    expect(squashed.facts.git).toMatchObject({ commitsAhead: 1, workInBase: true });
    expect(squashed.stage).toBe("merged-cleanup");

    git(repo, "checkout", "main");
    fs.writeFileSync(path.join(repo, "src", "later.ts"), "export const later = true;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "later work on main");
    git(repo, "push", "origin", "main");
    git(repo, "reset", "--hard", "HEAD~1");
    git(repo, "checkout", "-b", "feat/brand-new");
    const unstarted = statusJson(repo);
    expect(unstarted.facts.git).toMatchObject({ baseRef: "origin/main", commitsAhead: 0, commitsBehind: 1 });
    expect(unstarted.stage).toBe("ready-for-task");
    expect(unstarted.nextStep).toContain("origin/main");
  });

  it("marks the proof stale when a later commit reverts a file back to its base content", () => {
    const repo = initBootstrappedRepo("pb-status-revert-");
    git(repo, "checkout", "-b", "feat/checkout");
    const configPath = path.join(repo, "src", "config.ts");
    fs.writeFileSync(configPath, "export const ENABLE_DISCOUNT = true;\n");
    fs.writeFileSync(path.join(repo, "src", "checkout.ts"), "export const total = 2;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "discount");

    const started = Date.now();
    setWorkTimes(repo, new Date(started - 300_000));
    const latestDir = writeProof(repo, "PASS", new Date(started - 200_000));
    fs.writeFileSync(path.join(latestDir, "grade.json"), JSON.stringify({ verdict: "PASS" }));
    expect(statusJson(repo).stage).toBe("ready-for-pr");

    fs.writeFileSync(configPath, "export const ENABLE_DISCOUNT = false;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "turn the discount back off");
    const reverted = statusJson(repo);
    expect(reverted.stage).toBe("needs-verify");
    expect(reverted.facts.proof).toMatchObject({ state: "stale", staleFile: "src/config.ts" });
  });

  it("reports the repository stage when run from a subdirectory", () => {
    const repo = initBootstrappedRepo("pb-status-subdir-");
    const fromSubdir = statusJson(path.join(repo, "src"));
    expect(fromSubdir.stage).toBe("ready-for-task");
    expect(fromSubdir.dir).toBe(fs.realpathSync(repo));

    git(repo, "checkout", "-b", "feat/subdir");
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "demo", scripts: { extra: "true" } }));
    const withWork = statusJson(path.join(repo, "src"));
    expect(withWork.stage).toBe("needs-verify");
    expect(withWork.facts.doors).not.toBeNull();
  });

  it("does not treat leftover proof artifacts as a bootstrapped repo", () => {
    const repo = makeTempDir("pb-status-leftover-");
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "demo", scripts: {} }));
    fs.writeFileSync(path.join(repo, ".gitignore"), ".verify/artifacts/\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "initial");
    writeProof(repo, "PASS", new Date());

    const leftover = statusJson(repo);
    expect(leftover.stage).toBe("needs-bootstrap");
  });

  it("handles an unbootstrapped repo with a very large untracked tree", () => {
    const repo = makeTempDir("pb-status-large-");
    git(repo, "init", "-b", "main");
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "demo" }));
    const bulky = path.join(repo, "node_modules", "x".repeat(200));
    fs.mkdirSync(bulky, { recursive: true });
    for (let i = 0; i < 4500; i++) {
      fs.writeFileSync(path.join(bulky, `${i}-${"y".repeat(40)}.js`), "");
    }

    const large = statusJson(repo);
    expect(large.stage).toBe("needs-bootstrap");
    expect(large.signals.some((s) => s.includes("4501 uncommitted files"))).toBe(true);
  });

  it("warns when the one-way-door config is broken or missing instead of skipping the check", () => {
    const repo = initBootstrappedRepo("pb-status-doors-");
    git(repo, "checkout", "-b", "feat/doors");
    fs.writeFileSync(path.join(repo, "src", "checkout.ts"), "export const total = 3;\n");
    const doorsPath = path.join(repo, ".verify", "one-way-doors.yml");

    fs.writeFileSync(doorsPath, "rules: [not, a, valid, rule\n");
    const broken = statusJson(repo);
    expect(broken.facts.doors).toBeNull();
    expect(broken.doorWarning).toContain(".verify/one-way-doors.yml");
    expect(broken.doorWarning).toMatch(/not checked/i);

    fs.rmSync(doorsPath);
    const missing = statusJson(repo);
    expect(missing.doorWarning).toMatch(/missing/i);
  });
});
