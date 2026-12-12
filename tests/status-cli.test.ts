import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/index.js";
import { createProofRun } from "../src/verify/index.js";

interface StatusJson {
  dir: string;
  stage: string;
  summary: string;
  signals: string[];
  nextStep: string;
  thread: { action: "stay" | "fresh"; detail: string };
  doorWarning: string | null;
  upgradeWarning: string | null;
  facts: {
    git: {
      isGitRepo: boolean;
      hasCommits: boolean;
      branch: string | null;
      defaultBranch: string | null;
      baseRef: string | null;
      upstreamGone: boolean;
      commitsAhead: number;
      commitsBehind: number;
      workInBase: boolean;
    };
    proof: { state: string; grade: string | null };
    doors: { classification: string } | null;
    upgrade?: {
      currentCliVersion: string | null;
      repoDependencySpec: string | null;
      needsUpgrade: boolean;
      gaps: { id: string; message: string }[];
    } | null;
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

function writeProof(repo: string, overallStatus: "PASS" | "FAIL"): string {
  const run = createProofRun(path.join(repo, ".verify", "artifacts"), "demo");
  run.addCheck({ id: "c1", name: "Flow", kind: "runtime", status: overallStatus });
  run.finalize();
  return run.runDir;
}

function recordGrade(runDir: string, verdict: string, offsetMs = 60_000): void {
  const gradePath = path.join(runDir, "grade.json");
  fs.writeFileSync(gradePath, JSON.stringify({ verdict, grader: "other/model" }));
  const when = new Date(Date.now() + offsetMs);
  fs.utimesSync(gradePath, when, when);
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

    writeProof(repo, "FAIL");
    expect(statusJson(repo).facts.proof.state).toBe("failing");
    expect(statusJson(repo).stage).toBe("needs-verify");

    const firstRunDir = writeProof(repo, "PASS");
    const needsGrade = statusJson(repo);
    expect(needsGrade.stage).toBe("needs-grade");
    expect(needsGrade.nextStep).toMatch(/pb-grade/);

    fs.writeFileSync(pricingPath, "export const total = 3;\n");
    const stale = statusJson(repo);
    expect(stale.stage).toBe("needs-verify");
    expect(stale.facts.proof.state).toBe("stale");
    fs.writeFileSync(pricingPath, "export const total = 2;\n");
    expect(statusJson(repo).stage).toBe("needs-grade");

    git(repo, "add", "-A");
    git(repo, "commit", "-m", "discount");
    expect(statusJson(repo).stage).toBe("needs-grade");

    recordGrade(firstRunDir, "PASS");
    const readyForPr = statusJson(repo);
    expect(readyForPr.stage).toBe("ready-for-pr");
    expect(readyForPr.doorWarning).toBeNull();
    expect(readyForPr.nextStep).toContain("feat/discount");

    fs.mkdirSync(path.join(repo, "supabase", "migrations"), { recursive: true });
    fs.writeFileSync(path.join(repo, "supabase", "migrations", "001_init.sql"), "CREATE TABLE t(id int);\n");
    const unverifiedMigration = statusJson(repo);
    expect(unverifiedMigration.stage).toBe("needs-verify");
    expect(unverifiedMigration.facts.proof.state).toBe("stale");
    expect(unverifiedMigration.doorWarning).toContain("one-way-door-approved");

    const reusedRun = createProofRun(path.join(repo, ".verify", "artifacts"), "demo", path.basename(firstRunDir));
    reusedRun.addCheck({ id: "c1", name: "Flow", kind: "runtime", status: "PASS" });
    reusedRun.finalize();
    const staleGrade = path.join(firstRunDir, "grade.json");
    const beforeNewProof = new Date(Date.now() - 60_000);
    fs.utimesSync(staleGrade, beforeNewProof, beforeNewProof);
    const regrade = statusJson(repo);
    expect(regrade.stage).toBe("needs-grade");
    expect(regrade.facts.proof.grade).toBeNull();

    recordGrade(firstRunDir, "PASS");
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

  it("marks the proof stale when verified files are reverted, dropped, or deleted afterwards", () => {
    const repo = initBootstrappedRepo("pb-status-revert-");
    git(repo, "checkout", "-b", "feat/checkout");
    const configPath = path.join(repo, "src", "config.ts");
    fs.writeFileSync(configPath, "export const ENABLE_DISCOUNT = true;\n");
    fs.writeFileSync(path.join(repo, "src", "checkout.ts"), "export const total = 2;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "discount");
    fs.writeFileSync(path.join(repo, "src", "discount.ts"), "export const rate = 0.2;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "add discount module");
    const notesPath = path.join(repo, "supabase", "notes.sql");
    fs.mkdirSync(path.dirname(notesPath));
    fs.writeFileSync(notesPath, "-- untracked\n");

    const verify = (): void => {
      recordGrade(writeProof(repo, "PASS"), "PASS");
      expect(statusJson(repo).stage).toBe("ready-for-pr");
    };

    verify();
    fs.rmSync(path.dirname(notesPath), { recursive: true });
    const untrackedDeleted = statusJson(repo);
    expect(untrackedDeleted.stage).toBe("needs-verify");
    expect(untrackedDeleted.facts.proof.state).toBe("stale");

    verify();
    git(repo, "reset", "--hard", "HEAD~1");
    const commitDropped = statusJson(repo);
    expect(commitDropped.stage).toBe("needs-verify");
    expect(commitDropped.facts.proof.state).toBe("stale");

    verify();
    fs.writeFileSync(configPath, "export const ENABLE_DISCOUNT = false;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "turn the discount back off");
    const reverted = statusJson(repo);
    expect(reverted.stage).toBe("needs-verify");
    expect(reverted.facts.proof.state).toBe("stale");

    verify();
    const later = new Date(Date.now() + 120_000);
    fs.utimesSync(configPath, later, later);
    git(repo, "checkout", "main");
    git(repo, "checkout", "feat/checkout");
    expect(statusJson(repo).stage).toBe("ready-for-pr");
  });

  it("does not call a branch merged when its commits cancel out and the base has not moved", () => {
    const repo = initBootstrappedRepo("pb-status-cancel-");
    git(repo, "checkout", "-b", "feat/attempt");
    fs.writeFileSync(path.join(repo, "src", "checkout.ts"), "export const total = 5;\n");
    git(repo, "commit", "-am", "attempt");
    git(repo, "revert", "--no-edit", "HEAD");

    const cancelled = statusJson(repo);
    expect(cancelled.facts.git).toMatchObject({ commitsAhead: 2, commitsBehind: 0, workInBase: false });
    expect(cancelled.stage).not.toBe("merged-cleanup");
    expect(cancelled.nextStep).not.toMatch(/delete/i);

    git(repo, "commit", "--allow-empty", "-m", "empty");
    expect(statusJson(repo).stage).not.toBe("merged-cleanup");
  });

  it("does not mistake the current branch for the default branch when the default is not main or master", () => {
    const repo = makeTempDir("pb-status-trunk-");
    git(repo, "init", "-b", "trunk");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "demo", scripts: {} }));
    expect(runCliCaptured(["init", repo, "--stack", "node"]).code).toBe(0);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "bootstrap");
    git(repo, "checkout", "-b", "feat/login");
    fs.writeFileSync(path.join(repo, "login.ts"), "export const login = true;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "login");

    const unknown = statusJson(repo);
    expect(unknown.facts.git).toMatchObject({ defaultBranch: null, baseRef: null });
    expect(unknown.summary).toMatch(/default branch could not be determined/i);
    expect(unknown.nextStep).toContain("--base");
    expect(unknown.nextStep).not.toContain("feat/login");

    const withBase = statusJson(repo, ["--base", "trunk"]);
    expect(withBase.facts.git).toMatchObject({ defaultBranch: "trunk", baseRef: "trunk", commitsAhead: 1 });
    expect(withBase.stage).toBe("needs-verify");

    recordGrade(writeProof(repo, "PASS"), "PASS");
    const ready = statusJson(repo, ["--base", "trunk"]);
    expect(ready.stage).toBe("ready-for-pr");
    expect(ready.nextStep).toContain("`feat/login`");
    expect(ready.nextStep).toContain("against `trunk`");

    git(repo, "checkout", "trunk");
    git(repo, "merge", "--no-ff", "feat/login", "-m", "Merge feat/login");
    const onTrunk = statusJson(repo, ["--base", "trunk"]);
    expect(onTrunk.stage).toBe("ready-for-task");
    expect(onTrunk.thread.action).toBe("fresh");
    git(repo, "checkout", "feat/login");
    const merged = statusJson(repo, ["--base", "trunk"]);
    expect(merged.stage).toBe("merged-cleanup");
    expect(merged.nextStep).toContain("`trunk`");

    const origin = path.join(makeTempDir("pb-status-trunk-origin-"), "origin.git");
    git(repo, "init", "--bare", "-b", "trunk", origin);
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-u", "origin", "trunk");
    git(repo, "remote", "set-head", "origin", "trunk");
    expect(statusJson(repo).facts.git).toMatchObject({ defaultBranch: "trunk", baseRef: "origin/trunk" });
    expect(statusJson(repo).stage).toBe("merged-cleanup");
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
    writeProof(repo, "PASS");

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

  it("warns that an older v0.2.0 bootstrap needs pb-upgrade without changing the stage", () => {
    const cliVersion = (JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as { version: string }).version;
    const repo = initBootstrappedRepo("pb-status-upgrade-");
    const fresh = statusJson(repo);
    expect(fresh.stage).toBe("ready-for-task");
    expect(fresh.upgradeWarning).toBeNull();
    expect(fresh.facts.upgrade?.needsUpgrade).toBe(false);

    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "demo", scripts: {}, devDependencies: { potetobuild: "github:0xTropics/potetobuild#v0.2.0" } })
    );
    fs.writeFileSync(
      path.join(repo, ".verify", "runtime.mjs"),
      'import { createProofRun } from "potetobuild/verify";\nconst run = createProofRun(".verify/artifacts", "demo");\nrun.finalize();\n'
    );
    fs.writeFileSync(
      path.join(repo, ".github", "workflows", "potetobuild-ci.yml"),
      "jobs:\n  verify:\n    steps:\n      - run: npm ci\n      - run: npx potetobuild check-doors\n"
    );
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "simulate v0.2.0 bootstrap");

    const old = statusJson(repo);
    expect(old.stage).toBe("ready-for-task");
    expect(old.nextStep).toBe(fresh.nextStep);
    expect(old.facts.upgrade).toMatchObject({
      currentCliVersion: cliVersion,
      repoDependencySpec: "github:0xTropics/potetobuild#v0.2.0",
      needsUpgrade: true,
    });
    expect(old.facts.upgrade?.gaps.map((g) => g.id)).toEqual([
      "potetobuild-version",
      "runtime-env-guard",
      "runtime-flow-filter",
      "ci-pre-install-guard",
    ]);
    expect(old.upgradeWarning).toMatch(/pb-upgrade/);
    expect(old.signals.some((s) => s.startsWith("Upgrade check:"))).toBe(true);

    const text = runCliCaptured(["status", repo]);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/^Stage: ready-for-task/m);
    expect(text.stdout).toMatch(/^Upgrade warning: .*pb-upgrade/m);
  });
});
