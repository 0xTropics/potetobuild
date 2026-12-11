import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type RepoStatusFacts,
  classifyRepoStatus,
  readProofFacts,
  readRepoFileFacts,
  renderRepoStatusText,
} from "../src/core/status.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pb-status-"): string {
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

function makeFacts(overrides: {
  files?: Partial<RepoStatusFacts["files"]>;
  git?: Partial<RepoStatusFacts["git"]>;
  proof?: Partial<RepoStatusFacts["proof"]>;
  doors?: RepoStatusFacts["doors"];
  doorsError?: string;
}): RepoStatusFacts {
  return {
    files: {
      hasPackageJson: true,
      hasVerifyDir: true,
      specFiles: [],
      hasProjectFiles: true,
      ...overrides.files,
    },
    git: {
      isGitRepo: true,
      hasCommits: true,
      branch: "main",
      defaultBranch: "main",
      baseRef: null,
      linkedWorktree: false,
      upstreamGone: false,
      uncommittedFiles: 0,
      commitsAhead: 0,
      commitsBehind: 0,
      workInBase: false,
      tipOnBaseMainline: true,
      ...overrides.git,
    },
    proof: { state: "missing", grade: null, ...overrides.proof },
    doors: overrides.doors ?? null,
    doorsError: overrides.doorsError ?? null,
  };
}

const FEATURE_BRANCH = { branch: "feat/discount", baseRef: "main" };

function writeProof(
  rootDir: string,
  bundle: { overallStatus: "PASS" | "FAIL"; timestamp: string; checkStatus?: "PASS" | "FAIL" }
): string {
  const latestDir = path.join(rootDir, ".verify", "artifacts", "latest");
  fs.mkdirSync(latestDir, { recursive: true });
  fs.writeFileSync(
    path.join(latestDir, "proof.json"),
    JSON.stringify({
      version: 1,
      runId: "run-1",
      timestamp: bundle.timestamp,
      repoName: "demo",
      overallStatus: bundle.overallStatus,
      checks: [{ id: "c1", name: "Flow", kind: "runtime", status: bundle.checkStatus ?? bundle.overallStatus }],
      artifacts: [],
    })
  );
  fs.writeFileSync(path.join(latestDir, "proof.md"), `# Verification Proof Bundle (${bundle.overallStatus})\n`);
  return latestDir;
}

describe("classifyRepoStatus", () => {
  it("classifies pre-bootstrap stages from files alone, with or without git", () => {
    const empty = classifyRepoStatus(
      makeFacts({
        files: { hasPackageJson: false, hasVerifyDir: false, hasProjectFiles: false },
        git: { isGitRepo: false, hasCommits: false, branch: null, defaultBranch: null },
      })
    );
    expect(empty.stage).toBe("empty-repo");
    expect(empty.signals.some((s) => /not a git repository/i.test(s))).toBe(true);
    expect(empty.nextStep).toMatch(/git init/);
    expect(empty.nextStep).toMatch(/docs\/PRD\.md/);
    expect(empty.thread.action).toBe("stay");

    const emptyNoCommits = classifyRepoStatus(
      makeFacts({
        files: { hasPackageJson: false, hasVerifyDir: false, hasProjectFiles: false },
        git: { hasCommits: false },
      })
    );
    expect(emptyNoCommits.stage).toBe("empty-repo");
    expect(emptyNoCommits.signals.some((s) => /no commits yet/i.test(s))).toBe(true);
    expect(emptyNoCommits.nextStep).not.toMatch(/git init/);

    const specOnly = classifyRepoStatus(
      makeFacts({
        files: { hasPackageJson: false, hasVerifyDir: false, hasProjectFiles: false, specFiles: ["docs/PRD.md"] },
      })
    );
    expect(specOnly.stage).toBe("spec-only");
    expect(specOnly.nextStep).toContain("docs/PRD.md");
    expect(specOnly.thread.action).toBe("fresh");

    const needsBootstrap = classifyRepoStatus(makeFacts({ files: { hasVerifyDir: false, specFiles: ["docs/PRD.md"] } }));
    expect(needsBootstrap.stage).toBe("needs-bootstrap");
    expect(needsBootstrap.nextStep).toMatch(/pb-bootstrap/);
    expect(needsBootstrap.thread.action).toBe("fresh");

    const codeWithoutPackageJson = classifyRepoStatus(
      makeFacts({ files: { hasPackageJson: false, hasVerifyDir: false, hasProjectFiles: true } })
    );
    expect(codeWithoutPackageJson.stage).toBe("needs-bootstrap");
    expect(codeWithoutPackageJson.signals.some((s) => /no package\.json/i.test(s))).toBe(true);
  });

  it("classifies a clean bootstrapped default branch as ready-for-task and flags a stale default branch", () => {
    const ready = classifyRepoStatus(makeFacts({}));
    expect(ready.stage).toBe("ready-for-task");
    expect(ready.thread.action).toBe("fresh");
    expect(ready.nextStep).toMatch(/new branch/);

    const behind = classifyRepoStatus(makeFacts({ git: { baseRef: "origin/main", commitsBehind: 3 } }));
    expect(behind.stage).toBe("ready-for-task");
    expect(behind.nextStep).toMatch(/fast-forward/i);
    expect(behind.signals.some((s) => s.includes("3 behind"))).toBe(true);

    const freshBranch = classifyRepoStatus(makeFacts({ git: FEATURE_BRANCH }));
    expect(freshBranch.stage).toBe("ready-for-task");
    expect(freshBranch.thread.action).toBe("stay");
  });

  it("requires verification for work without a fresh passing Proof Bundle", () => {
    for (const state of ["missing", "invalid", "failing", "stale"] as const) {
      const dirty = classifyRepoStatus(
        makeFacts({ git: { ...FEATURE_BRANCH, uncommittedFiles: 2 }, proof: { state, staleFile: "src/a.ts" } })
      );
      expect(dirty.stage, state).toBe("needs-verify");
      expect(dirty.nextStep).toMatch(/pb-verify/);
      expect(dirty.thread.action).toBe("stay");
    }

    const committed = classifyRepoStatus(makeFacts({ git: { ...FEATURE_BRANCH, commitsAhead: 2 } }));
    expect(committed.stage).toBe("needs-verify");
    expect(committed.signals.some((s) => s.includes("2 ahead"))).toBe(true);

    const stale = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, commitsAhead: 1 }, proof: { state: "stale", staleFile: "src/a.ts" } })
    );
    expect(stale.signals.some((s) => s.includes("src/a.ts"))).toBe(true);

    const onDefault = classifyRepoStatus(makeFacts({ git: { uncommittedFiles: 1 } }));
    expect(onDefault.stage).toBe("needs-verify");
    expect(onDefault.signals.some((s) => /default branch/i.test(s) && /feature branch/i.test(s))).toBe(true);

    const bootstrappedWithoutGit = classifyRepoStatus(
      makeFacts({ git: { isGitRepo: false, hasCommits: false, branch: null, defaultBranch: null } })
    );
    expect(bootstrappedWithoutGit.stage).toBe("needs-verify");
    expect(bootstrappedWithoutGit.nextStep).toMatch(/git init/);
  });

  it("moves from needs-grade to ready-for-pr only when a PASS grade is recorded", () => {
    const passing = { state: "passing", timestamp: "2026-12-10T10:00:00.000Z" } as const;
    const needsGrade = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, commitsAhead: 1 }, proof: { ...passing, grade: null } })
    );
    expect(needsGrade.stage).toBe("needs-grade");
    expect(needsGrade.nextStep).toMatch(/pb-grade/);
    expect(needsGrade.thread.action).toBe("stay");

    const changesRequired = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, commitsAhead: 1 }, proof: { ...passing, grade: "CHANGES_REQUIRED" } })
    );
    expect(changesRequired.stage).toBe("needs-grade");
    expect(changesRequired.nextStep).toMatch(/CHANGES_REQUIRED/);

    const readyForPr = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, commitsAhead: 1 }, proof: { ...passing, grade: "PASS" } })
    );
    expect(readyForPr.stage).toBe("ready-for-pr");
    expect(readyForPr.nextStep).toMatch(/pull request/i);
    expect(readyForPr.nextStep).toContain("feat/discount");
    expect(readyForPr.doorWarning).toBeNull();

    const uncommittedReady = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, uncommittedFiles: 1 }, proof: { ...passing, grade: "PASS" } })
    );
    expect(uncommittedReady.stage).toBe("ready-for-pr");
    expect(uncommittedReady.nextStep).toMatch(/commit/i);

    const detachedReady = classifyRepoStatus(
      makeFacts({ git: { branch: null, baseRef: "main", commitsAhead: 1 }, proof: { ...passing, grade: "PASS" } })
    );
    expect(detachedReady.stage).toBe("ready-for-pr");
    expect(detachedReady.nextStep).toMatch(/feature branch/i);
    expect(detachedReady.nextStep).not.toMatch(/push this detached head/i);
  });

  it("warns about one-way doors whenever changed files are HUMAN_REVIEW_REQUIRED", () => {
    const doors = {
      classification: "HUMAN_REVIEW_REQUIRED",
      checkedFiles: 2,
      matches: [
        {
          ruleId: "database-migrations",
          description: "Database schema migrations cannot be cleanly reversed after deploy",
          file: "supabase/migrations/001.sql",
          action: "require_human_review",
          matchedBy: "path",
        },
      ],
    } as const;
    const readyForPr = classifyRepoStatus(
      makeFacts({
        git: { ...FEATURE_BRANCH, commitsAhead: 1 },
        proof: { state: "passing", grade: "PASS" },
        doors: { ...doors, matches: [...doors.matches] },
      })
    );
    expect(readyForPr.stage).toBe("ready-for-pr");
    expect(readyForPr.doorWarning).toContain("HUMAN_REVIEW_REQUIRED");
    expect(readyForPr.doorWarning).toContain("one-way-door-approved");
    expect(readyForPr.doorWarning).toContain("supabase/migrations/001.sql");

    const needsVerify = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, uncommittedFiles: 1 }, doors: { ...doors, matches: [...doors.matches] } })
    );
    expect(needsVerify.stage).toBe("needs-verify");
    expect(needsVerify.doorWarning).toContain("one-way-door-approved");

    const twoWay = classifyRepoStatus(
      makeFacts({
        git: { ...FEATURE_BRANCH, uncommittedFiles: 1 },
        doors: { classification: "TWO_WAY_DOOR", checkedFiles: 1, matches: [] },
      })
    );
    expect(twoWay.doorWarning).toBeNull();
  });

  it("warns instead of staying silent when the one-way-door config cannot be checked", () => {
    const unchecked = classifyRepoStatus(
      makeFacts({
        git: { ...FEATURE_BRANCH, commitsAhead: 1 },
        proof: { state: "passing", grade: "PASS" },
        doorsError: "`.verify/one-way-doors.yml` is missing",
      })
    );
    expect(unchecked.stage).toBe("ready-for-pr");
    expect(unchecked.doorWarning).toContain("`.verify/one-way-doors.yml` is missing");
    expect(unchecked.doorWarning).toMatch(/not checked/i);
    expect(unchecked.signals.some((s) => /one-way doors: not checked/i.test(s))).toBe(true);

    const cleanDefault = classifyRepoStatus(makeFacts({ doorsError: "`.verify/one-way-doors.yml` is missing" }));
    expect(cleanDefault.doorWarning).toBeNull();
  });

  it("recommends cleanup only when the branch's work is provably in the base", () => {
    const merged = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, commitsBehind: 1, tipOnBaseMainline: false } })
    );
    expect(merged.stage).toBe("merged-cleanup");
    expect(merged.nextStep).toContain("feat/discount");
    expect(merged.nextStep).toMatch(/fast-forward/i);
    expect(merged.nextStep).not.toMatch(/worktree/i);
    expect(merged.thread.action).toBe("fresh");

    const squashMergedWorktree = classifyRepoStatus(
      makeFacts({
        git: { ...FEATURE_BRANCH, commitsAhead: 3, upstreamGone: true, workInBase: true, linkedWorktree: true },
      })
    );
    expect(squashMergedWorktree.stage).toBe("merged-cleanup");
    expect(squashMergedWorktree.nextStep).toMatch(/worktree/i);

    const squashMergedRemoteKept = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, commitsAhead: 3, commitsBehind: 1, workInBase: true } })
    );
    expect(squashMergedRemoteKept.stage).toBe("merged-cleanup");

    const fastForwardMergedAndDeleted = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, upstreamGone: true } })
    );
    expect(fastForwardMergedAndDeleted.stage).toBe("merged-cleanup");

    const goneButDirty = classifyRepoStatus(
      makeFacts({
        git: { ...FEATURE_BRANCH, commitsAhead: 3, upstreamGone: true, workInBase: true, uncommittedFiles: 1 },
      })
    );
    expect(goneButDirty.stage).toBe("needs-verify");
  });

  it("never recommends deleting a branch whose commits are not in the base", () => {
    const closedUnmerged = classifyRepoStatus(
      makeFacts({ git: { ...FEATURE_BRANCH, commitsAhead: 3, upstreamGone: true, workInBase: false } })
    );
    expect(closedUnmerged.stage).toBe("needs-verify");
    expect(closedUnmerged.nextStep).not.toMatch(/delete/i);
    expect(closedUnmerged.signals.some((s) => /not in `main`/.test(s) && /do not delete/i.test(s))).toBe(true);

    const goneWithoutBase = classifyRepoStatus(
      makeFacts({ git: { branch: "feat/discount", baseRef: null, upstreamGone: true } })
    );
    expect(goneWithoutBase.stage).not.toBe("merged-cleanup");
  });

  it("treats a new branch cut from a stale base as unstarted, not merged", () => {
    const unstarted = classifyRepoStatus(
      makeFacts({ git: { branch: "feat/new", baseRef: "origin/main", commitsBehind: 3, tipOnBaseMainline: true } })
    );
    expect(unstarted.stage).toBe("ready-for-task");
    expect(unstarted.thread.action).toBe("stay");
    expect(unstarted.nextStep).toContain("origin/main");
    expect(unstarted.nextStep).toMatch(/3 commits behind/);
  });

  it("renders a concise plain-English report with stage, signals, next step, thread advice, and door warning", () => {
    const status = classifyRepoStatus(
      makeFacts({
        git: { ...FEATURE_BRANCH, commitsAhead: 1 },
        proof: { state: "passing", grade: "PASS" },
        doors: {
          classification: "HUMAN_REVIEW_REQUIRED",
          checkedFiles: 1,
          matches: [
            {
              ruleId: "ci",
              description: "CI config",
              file: "package.json",
              action: "require_human_review",
              matchedBy: "path",
            },
          ],
        },
      })
    );
    const text = renderRepoStatusText(status);
    expect(text).toMatch(/^Stage: ready-for-pr/m);
    expect(text).toMatch(/^Signals:/m);
    expect(text).toMatch(/^Next step: /m);
    expect(text).toMatch(/^Thread: stay in the current thread/m);
    expect(text).toMatch(/^Warning: .*one-way-door-approved/m);

    const clean = renderRepoStatusText(classifyRepoStatus(makeFacts({})));
    expect(clean).toMatch(/^Thread: open a fresh thread/m);
    expect(clean).not.toMatch(/^Warning:/m);
  });
});

describe("readRepoFileFacts", () => {
  it("reports empty, spec-only, package.json, and bootstrapped directories without throwing", () => {
    const dir = makeTempDir();
    expect(readRepoFileFacts(dir)).toEqual({
      hasPackageJson: false,
      hasVerifyDir: false,
      specFiles: [],
      hasProjectFiles: false,
    });

    fs.mkdirSync(path.join(dir, ".git"));
    fs.writeFileSync(path.join(dir, "README.md"), "# Demo\n");
    fs.mkdirSync(path.join(dir, "docs"));
    fs.writeFileSync(path.join(dir, "docs", "notes.md"), "notes\n");
    expect(readRepoFileFacts(dir).hasProjectFiles).toBe(false);
    expect(readRepoFileFacts(dir).specFiles).toEqual([]);

    fs.writeFileSync(path.join(dir, "docs", "PRD.md"), "# PRD\n");
    fs.writeFileSync(path.join(dir, "docs", "spec.md"), "# Spec\n");
    expect(readRepoFileFacts(dir).specFiles).toEqual(["docs/PRD.md", "docs/spec.md"]);

    fs.writeFileSync(path.join(dir, "package.json"), "{}\n");
    fs.mkdirSync(path.join(dir, ".verify", "artifacts", "latest"), { recursive: true });
    expect(readRepoFileFacts(dir).hasVerifyDir).toBe(false);
    fs.writeFileSync(path.join(dir, ".verify", "feature-map.md"), "# Feature Map\n");
    expect(readRepoFileFacts(dir)).toEqual({
      hasPackageJson: true,
      hasVerifyDir: true,
      specFiles: ["docs/PRD.md", "docs/spec.md"],
      hasProjectFiles: true,
    });

    expect(readRepoFileFacts(path.join(dir, "does-not-exist"))).toEqual({
      hasPackageJson: false,
      hasVerifyDir: false,
      specFiles: [],
      hasProjectFiles: false,
    });
  });
});

describe("readProofFacts", () => {
  it("reports missing, invalid, failing, stale, and passing proof bundles plus recorded grades", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "src"));
    const workFile = path.join(dir, "src", "a.ts");
    fs.writeFileSync(workFile, "export const a = 1;\n");
    const proofTime = new Date("2026-12-10T10:00:00.000Z");
    const before = new Date(proofTime.getTime() - 60_000);
    const after = new Date(proofTime.getTime() + 60_000);
    fs.utimesSync(workFile, before, before);
    fs.utimesSync(path.join(dir, "src"), before, before);

    expect(readProofFacts(dir, dir, ["src/a.ts"])).toEqual({ state: "missing", grade: null });

    const latestDir = writeProof(dir, { overallStatus: "FAIL", timestamp: proofTime.toISOString() });
    expect(readProofFacts(dir, dir, ["src/a.ts"]).state).toBe("failing");

    writeProof(dir, { overallStatus: "PASS", checkStatus: "FAIL", timestamp: proofTime.toISOString() });
    expect(readProofFacts(dir, dir, ["src/a.ts"]).state).toBe("invalid");

    fs.writeFileSync(path.join(latestDir, "proof.json"), "{ not json");
    expect(readProofFacts(dir, dir, ["src/a.ts"]).state).toBe("invalid");

    writeProof(dir, { overallStatus: "PASS", timestamp: proofTime.toISOString() });
    expect(readProofFacts(dir, dir, ["src/a.ts", "src/deleted.ts"])).toEqual({
      state: "passing",
      timestamp: proofTime.toISOString(),
      grade: null,
    });

    fs.unlinkSync(path.join(latestDir, "proof.md"));
    expect(readProofFacts(dir, dir, ["src/a.ts"]).state).toBe("missing");
    writeProof(dir, { overallStatus: "PASS", timestamp: proofTime.toISOString() });

    fs.utimesSync(workFile, after, after);
    expect(readProofFacts(dir, dir, ["src/a.ts"])).toEqual({
      state: "stale",
      timestamp: proofTime.toISOString(),
      staleFile: "src/a.ts",
      grade: null,
    });
    expect(readProofFacts(dir, dir, []).state).toBe("passing");
    fs.utimesSync(workFile, before, before);

    fs.utimesSync(path.join(dir, "src"), after, after);
    expect(readProofFacts(dir, dir, ["src/a.ts", "src/gone/deleted.ts"])).toMatchObject({
      state: "stale",
      staleFile: "src/gone/deleted.ts",
    });
    fs.utimesSync(path.join(dir, "src"), before, before);
    expect(readProofFacts(dir, dir, ["../outside/deleted.ts"]).state).toBe("passing");

    fs.writeFileSync(path.join(latestDir, "extra.log"), "log\n");
    fs.utimesSync(path.join(latestDir, "extra.log"), after, after);
    expect(readProofFacts(dir, dir, ["src/a.ts", ".verify/artifacts/latest/extra.log"]).state).toBe("passing");

    const gradePath = path.join(latestDir, "grade.json");
    fs.writeFileSync(gradePath, JSON.stringify({ verdict: "PASS", grader: "other/model" }));
    fs.utimesSync(gradePath, after, after);
    expect(readProofFacts(dir, dir, ["src/a.ts"]).grade).toBe("PASS");
    fs.utimesSync(gradePath, proofTime, proofTime);
    expect(readProofFacts(dir, dir, ["src/a.ts"]).grade).toBe("PASS");
    fs.utimesSync(gradePath, before, before);
    expect(readProofFacts(dir, dir, ["src/a.ts"]).grade).toBeNull();
    fs.utimesSync(gradePath, after, after);
    fs.writeFileSync(path.join(latestDir, "grade.json"), JSON.stringify({ verdict: "CHANGES_REQUIRED" }));
    expect(readProofFacts(dir, dir, ["src/a.ts"]).grade).toBe("CHANGES_REQUIRED");
    fs.writeFileSync(path.join(latestDir, "grade.json"), JSON.stringify({ verdict: "looks fine" }));
    expect(readProofFacts(dir, dir, ["src/a.ts"]).grade).toBeNull();
    fs.writeFileSync(path.join(latestDir, "grade.json"), "not json");
    expect(readProofFacts(dir, dir, ["src/a.ts"]).grade).toBeNull();
  });
});
