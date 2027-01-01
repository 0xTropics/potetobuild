import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/index.js";
import {
  BASELINE_CLAUDE_MD,
  DEFAULT_GITIGNORE_ENTRIES,
  buildBaselineAgentsMd,
  mergeGitignore,
  parseGitHubRepoSlug,
  scaffoldBaselineRepoFiles,
} from "../src/core/init-repo.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function captureCli(argv: string[]): { exit: number; stdout: string; stderr: string } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
    stdout.push(args.map(String).join(" "));
  });
  const errSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
    stderr.push(args.map(String).join(" "));
  });
  try {
    const exit = runCli(argv);
    return { exit, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  } finally {
    logSpy.mockRestore();
    errSpy.mockRestore();
  }
}

function withStubGh(
  options: { authFail?: boolean; bareRemoteDir?: string },
  fn: (logFile: string) => void
): void {
  const binDir = makeTempDir("pb-stub-gh-bin-");
  const logFile = path.join(binDir, "gh-calls.log");
  const ghPath = path.join(binDir, "gh");
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + "\\n");
if (args[0] === "auth" && args[1] === "status") {
  process.exit(${options.authFail ? "1" : "0"});
}
if (args[0] === "repo" && args[1] === "create") {
  const remoteDir = ${JSON.stringify(options.bareRemoteDir ?? "")};
  if (remoteDir) {
    execFileSync("git", ["remote", "add", "origin", remoteDir], { stdio: "inherit" });
    execFileSync("git", ["push", "-u", "origin", "HEAD"], { stdio: "inherit" });
  }
  process.exit(0);
}
if (args[0] === "label" && args[1] === "create") {
  process.exit(0);
}
process.exit(0);
`;
  fs.writeFileSync(ghPath, script, { mode: 0o755 });
  const prevPath = process.env.PATH ?? "";
  process.env.PATH = `${binDir}${path.delimiter}${prevPath}`;
  try {
    fn(logFile);
  } finally {
    process.env.PATH = prevPath;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("init-repo core helpers", () => {
  it("merges missing .gitignore entries and preserves existing !.env* negations under git check-ignore", () => {
    const fresh = mergeGitignore(null);
    expect(fresh.added).toEqual([...DEFAULT_GITIGNORE_ENTRIES]);
    expect(fresh.content.endsWith("\n")).toBe(true);

    const existing = ".env*\n!.env.example\n!.env.test\n";
    const merged = mergeGitignore(existing);
    expect(merged.content).toContain(".env.*");

    const dir = makeTempDir("pb-gitignore-check-");
    execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
    fs.writeFileSync(path.join(dir, ".gitignore"), merged.content, "utf8");

    const envIgnored = spawnSync("git", ["check-ignore", ".env.local"], { cwd: dir });
    expect(envIgnored.status).toBe(0);
    const exampleIgnored = spawnSync("git", ["check-ignore", ".env.example"], { cwd: dir });
    expect(exampleIgnored.status).toBe(1);
    const testEnvIgnored = spawnSync("git", ["check-ignore", ".env.test"], { cwd: dir });
    expect(testEnvIgnored.status).toBe(1);

    const complete = mergeGitignore(fresh.content);
    expect(complete.added).toEqual([]);
    expect(complete.content).toBe(fresh.content);
  });

  it("parses GitHub HTTPS and SSH remote URLs into owner/repo slugs", () => {
    expect(parseGitHubRepoSlug("https://github.com/0xTropics/demo.git")).toBe("0xTropics/demo");
    expect(parseGitHubRepoSlug("git@github.com:0xTropics/demo.git")).toBe("0xTropics/demo");
    expect(parseGitHubRepoSlug("ssh://git@github.com/0xTropics/demo")).toBe("0xTropics/demo");
    expect(parseGitHubRepoSlug("/tmp/local-bare-origin.git")).toBeNull();
  });

  it("builds a concise starter AGENTS.md under 50 lines with repo name and workflow rules", () => {
    const content = buildBaselineAgentsMd("my-cool-app");
    const lines = content.trimEnd().split("\n");
    expect(lines.length).toBeLessThanOrEqual(50);
    expect(content).toContain("# my-cool-app");
    expect(content).toMatch(/never edit code directly on `main`/i);
    expect(content).toContain("Co-Authored-By");
    expect(content).toContain("pb-bootstrap");
    expect(content).toContain("## Commands");
    expect(content).toContain("## Architecture & Boundaries");
  });

  it("scaffolds baseline files without overwriting existing AGENTS.md or CLAUDE.md unless forced", () => {
    const dir = makeTempDir("pb-init-repo-core-");
    const dry = scaffoldBaselineRepoFiles(dir, { dryRun: true, repoName: "demo-app" });
    expect(dry.actions.map((a) => `${a.file}:${a.status}`)).toEqual([
      ".gitignore:would-create",
      "AGENTS.md:would-create",
      "CLAUDE.md:would-create",
    ]);
    expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);

    fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Custom agents\n", "utf8");
    const created = scaffoldBaselineRepoFiles(dir, { repoName: "demo-app" });
    expect(created.actions.find((a) => a.file === "AGENTS.md")?.status).toBe("skipped");
    expect(created.actions.find((a) => a.file === "CLAUDE.md")?.status).toBe("created");
    expect(created.actions.find((a) => a.file === ".gitignore")?.status).toBe("created");
    expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toBe("# Custom agents\n");
    expect(fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8")).toBe(BASELINE_CLAUDE_MD);

    const forced = scaffoldBaselineRepoFiles(dir, { force: true, repoName: "demo-app" });
    expect(forced.actions.find((a) => a.file === "AGENTS.md")?.status).toBe("updated");
    expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toContain("# demo-app");
  });
});

describe("potetobuild init-repo CLI", () => {
  it("initializes a fresh local repo on main with baseline files, clean commit, and no AI attribution", () => {
    const dir = makeTempDir("pb-init-repo-cli-");
    const res = captureCli(["init-repo", dir, "--no-github", "--json"]);
    expect(res.exit, res.stderr).toBe(0);

    const parsed = JSON.parse(res.stdout) as {
      repoName: string;
      git: { initialized: string; branch: string; committed: string; clean: boolean };
      github: { status: string };
    };
    expect(parsed.repoName).toBe(path.basename(dir));
    expect(parsed.git.initialized).toBe("initialized");
    expect(parsed.git.branch).toBe("main");
    expect(parsed.git.committed).toBe("committed");
    expect(parsed.git.clean).toBe(true);
    expect(parsed.github.status).toBe("skipped");

    const log = execFileSync("git", ["log", "-1", "--pretty=%B"], { cwd: dir, encoding: "utf8" });
    expect(log).toContain("chore: initialize repository baseline");
    expect(log).not.toMatch(/Co-Authored-By/i);

    const rerun = captureCli(["init-repo", dir, "--no-github", "--json"]);
    expect(rerun.exit, rerun.stderr).toBe(0);
    const rerunParsed = JSON.parse(rerun.stdout) as {
      git: { initialized: string; committed: string; clean: boolean };
    };
    expect(rerunParsed.git.initialized).toBe("already-initialized");
    expect(rerunParsed.git.committed).toBe("nothing-to-commit");
    expect(rerunParsed.git.clean).toBe(true);
  });

  it("refuses when unrelated files such as .env are already staged", () => {
    const dir = makeTempDir("pb-init-repo-staged-");
    execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
    fs.writeFileSync(path.join(dir, ".env"), "SECRET=123\n", "utf8");
    execFileSync("git", ["add", ".env"], { cwd: dir, stdio: "ignore" });

    const res = captureCli(["init-repo", dir, "--no-github"]);
    expect(res.exit).toBe(1);
    expect(res.stderr).toMatch(/unrelated files are already staged/i);
    expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);
  });

  it("renames an unborn master branch to main and pushes to an existing origin", () => {
    const bare = makeTempDir("pb-init-repo-bare-");
    execFileSync("git", ["init", "--bare"], { cwd: bare, stdio: "ignore" });

    const dir = makeTempDir("pb-init-repo-unborn-");
    execFileSync("git", ["init", "-b", "master"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["remote", "add", "origin", bare], { cwd: dir, stdio: "ignore" });

    withStubGh({}, (logFile) => {
      const res = captureCli(["init-repo", dir, "--owner", "0xTropics", "--json"]);
      expect(res.exit, res.stderr).toBe(0);
      const parsed = JSON.parse(res.stdout) as {
        git: { branch: string; committed: string; clean: boolean };
        github: { status: string; labelStatus: string };
      };
      expect(parsed.git.branch).toBe("main");
      expect(parsed.git.committed).toBe("committed");
      expect(parsed.git.clean).toBe(true);
      expect(parsed.github.status).toBe("pushed-origin");
      expect(parsed.github.labelStatus).toBe("ensured");

      const bareHeads = execFileSync("git", ["branch", "--list"], { cwd: bare, encoding: "utf8" });
      expect(bareHeads).toContain("main");

      const calls = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
      expect(calls.some((c) => c[0] === "label" && c.includes("--repo") && c.includes(`0xTropics/${path.basename(dir)}`))).toBe(true);
    });
  });

  it("creates a private repo via gh with --owner and checks gh auth before writing files", () => {
    const failDir = makeTempDir("pb-init-repo-authfail-");
    withStubGh({ authFail: true }, () => {
      const res = captureCli(["init-repo", failDir]);
      expect(res.exit).toBe(1);
      expect(res.stderr).toMatch(/gh CLI is not authenticated/i);
      expect(fs.existsSync(path.join(failDir, "AGENTS.md"))).toBe(false);
      expect(fs.existsSync(path.join(failDir, ".git"))).toBe(false);
    });

    const bare = makeTempDir("pb-init-repo-create-bare-");
    execFileSync("git", ["init", "--bare"], { cwd: bare, stdio: "ignore" });
    const okDir = makeTempDir("pb-init-repo-create-");

    withStubGh({ bareRemoteDir: bare }, (logFile) => {
      const res = captureCli(["init-repo", okDir, "--name", "fresh-app", "--owner", "0xTropics", "--json"]);
      expect(res.exit, res.stderr).toBe(0);
      const parsed = JSON.parse(res.stdout) as { github: { status: string; labelStatus: string } };
      expect(parsed.github.status).toBe("created-private");
      expect(parsed.github.labelStatus).toBe("ensured");

      const calls = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
      expect(
        calls.some(
          (c) =>
            c[0] === "repo" &&
            c[1] === "create" &&
            c[2] === "0xTropics/fresh-app" &&
            c.includes("--private") &&
            c.includes("--push")
        )
      ).toBe(true);
      expect(calls.some((c) => c[0] === "label" && c.includes("one-way-door-approved"))).toBe(true);
    });
  });

  it("refuses when an existing repo with commits is on a non-main branch or inside a nested subdir", () => {
    const dir = makeTempDir("pb-init-repo-branch-");
    execFileSync("git", ["init", "-b", "feat/work"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "--allow-empty", "-m", "initial"], { cwd: dir, stdio: "ignore" });

    const branchRes = captureCli(["init-repo", dir, "--no-github"]);
    expect(branchRes.exit).toBe(1);
    expect(branchRes.stderr).toMatch(/Switch to 'main' first/i);
    expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);

    const nested = path.join(dir, "packages", "sub");
    fs.mkdirSync(nested, { recursive: true });
    const nestedRes = captureCli(["init-repo", nested, "--no-github"]);
    expect(nestedRes.exit).toBe(1);
    expect(nestedRes.stderr).toMatch(/nested git repository/i);
    expect(fs.existsSync(path.join(nested, ".git"))).toBe(false);
  });

  it("supports --dry-run accurately without modifying disk or initializing git", () => {
    const dir = makeTempDir("pb-init-repo-dry-");
    const res = captureCli(["init-repo", dir, "--dry-run", "--json"]);
    expect(res.exit, res.stderr).toBe(0);
    expect(fs.existsSync(path.join(dir, ".git"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);

    const existing = makeTempDir("pb-init-repo-dry-existing-");
    execFileSync("git", ["init", "-b", "main"], { cwd: existing, stdio: "ignore" });
    execFileSync("git", ["commit", "--allow-empty", "-m", "init"], { cwd: existing, stdio: "ignore" });
    fs.writeFileSync(path.join(existing, "AGENTS.md"), "# temp\n", "utf8");
    const dryExisting = captureCli(["init-repo", existing, "--no-github", "--dry-run", "--json"]);
    expect(dryExisting.exit, dryExisting.stderr).toBe(0);
    const parsed = JSON.parse(dryExisting.stdout) as { git: { committed: string; clean: boolean } };
    expect(parsed.git.committed).toBe("would-commit");
    expect(parsed.git.clean).toBe(false);
  });

  it("rejects invalid --name values including leading hyphens", () => {
    const dir = makeTempDir("pb-init-repo-bad-");
    const slashRes = captureCli(["init-repo", dir, "--name", "bad/repo name", "--no-github"]);
    expect(slashRes.exit).toBe(1);
    expect(slashRes.stderr).toMatch(/Invalid repository name/i);

    const hyphenRes = captureCli(["init-repo", dir, "--name=--public", "--no-github"]);
    expect(hyphenRes.exit).toBe(1);
    expect(hyphenRes.stderr).toMatch(/Invalid repository name/i);
  });
});
