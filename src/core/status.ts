import fs from "node:fs";
import path from "node:path";
import type { DoorEvaluationResult } from "./doors.js";
import { validateProofBundle } from "./proof.js";
import type { UpgradeFacts } from "./upgrade.js";

export type RepoStage =
  | "empty-repo"
  | "spec-only"
  | "needs-bootstrap"
  | "ready-for-task"
  | "needs-verify"
  | "needs-grade"
  | "ready-for-pr"
  | "merged-cleanup";

export interface RepoFileFacts {
  hasPackageJson: boolean;
  hasVerifyDir: boolean;
  specFiles: string[];
  hasProjectFiles: boolean;
}

export interface RepoGitFacts {
  isGitRepo: boolean;
  hasCommits: boolean;
  branch: string | null;
  defaultBranch: string | null;
  baseRef: string | null;
  linkedWorktree: boolean;
  upstreamGone: boolean;
  uncommittedFiles: number;
  commitsAhead: number;
  commitsBehind: number;
  workInBase: boolean;
  tipOnBaseMainline: boolean;
}

export type ProofState = "missing" | "invalid" | "failing" | "partial" | "unfingerprinted" | "stale" | "passing";
export type GradeVerdict = "PASS" | "CHANGES_REQUIRED";

export interface ProofFacts {
  state: ProofState;
  timestamp?: string;
  grade: GradeVerdict | null;
}

export interface RepoStatusFacts {
  files: RepoFileFacts;
  git: RepoGitFacts;
  proof: ProofFacts;
  doors: DoorEvaluationResult | null;
  doorsError: string | null;
  upgrade?: UpgradeFacts | null;
}

export interface ThreadAdvice {
  action: "stay" | "fresh";
  detail: string;
}

export interface RepoStatus {
  stage: RepoStage;
  summary: string;
  signals: string[];
  nextStep: string;
  thread: ThreadAdvice;
  doorWarning: string | null;
  upgradeWarning: string | null;
  facts: RepoStatusFacts;
}

const SPEC_BASENAMES = new Set(["prd.md", "spec.md"]);
const NON_PROJECT_ENTRY_RE = /^(?:\..*|docs|readme(?:\..*)?|license(?:\..*)?|agents\.md|claude\.md)$/i;
const PROOF_ARTIFACT_PATH_RE = /(?:^|\/)\.verify\/artifacts\//;
const LATEST_PROOF_DIR = path.join(".verify", "artifacts", "latest");

/**
 * Return true for paths inside a `.verify/artifacts/` directory, which hold proof output rather than work.
 */
export function isProofArtifactPath(file: string): boolean {
  return PROOF_ARTIFACT_PATH_RE.test(file.replace(/\\/g, "/"));
}

function listDirNames(dir: string): string[] {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/**
 * Read the file-level facts `potetobuild status` needs from `rootDir` (spec, package.json, `.verify/`).
 */
export function readRepoFileFacts(rootDir: string): RepoFileFacts {
  const absRoot = path.resolve(rootDir);
  const rootNames = listDirNames(absRoot);
  const specFiles = [
    ...listDirNames(path.join(absRoot, "docs"))
      .filter((name) => SPEC_BASENAMES.has(name.toLowerCase()))
      .map((name) => `docs/${name}`),
    ...rootNames.filter((name) => SPEC_BASENAMES.has(name.toLowerCase())),
  ].filter((rel) => isFile(path.join(absRoot, rel)));

  return {
    hasPackageJson: isFile(path.join(absRoot, "package.json")),
    hasVerifyDir: listDirNames(path.join(absRoot, ".verify")).some((name) => name !== "artifacts"),
    specFiles,
    hasProjectFiles: rootNames.some((name) => !NON_PROJECT_ENTRY_RE.test(name) && !SPEC_BASENAMES.has(name.toLowerCase())),
  };
}

function readGradeVerdict(latestDir: string, proofTimeMs: number): GradeVerdict | null {
  const gradePath = path.join(latestDir, "grade.json");
  try {
    if (Math.floor(fs.statSync(gradePath).mtimeMs) <= proofTimeMs) return null;
    const parsed = JSON.parse(fs.readFileSync(gradePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const verdict = (parsed as { verdict?: unknown }).verdict;
    return verdict === "PASS" || verdict === "CHANGES_REQUIRED" ? verdict : null;
  } catch {
    return null;
  }
}

/**
 * Read `.verify/artifacts/latest/` under `rootDir` and decide whether its Proof Bundle passes and still
 * describes the current files: the `workTreeFingerprint` it recorded must equal `workTreeFingerprint`, the
 * fingerprint of the work tree as it is now (null when it cannot be computed). Also read the grade recorded
 * beside the proof; a grade not written after the Proof Bundle's timestamp belongs to an older proof and is
 * ignored. A passing, current proof that ran only some flows (`filteredFlows`) is `partial`, and any grade
 * beside it is ignored.
 */
export function readProofFacts(rootDir: string, workTreeFingerprint: string | null): ProofFacts {
  const latestDir = path.join(path.resolve(rootDir), LATEST_PROOF_DIR);
  const proofJsonPath = path.join(latestDir, "proof.json");
  if (!isFile(proofJsonPath) || !isFile(path.join(latestDir, "proof.md"))) {
    return { state: "missing", grade: null };
  }

  let bundle: { overallStatus?: unknown; timestamp?: unknown; workTreeFingerprint?: unknown; filteredFlows?: unknown };
  try {
    bundle = JSON.parse(fs.readFileSync(proofJsonPath, "utf8")) as typeof bundle;
  } catch {
    return { state: "invalid", grade: null };
  }
  if (validateProofBundle(bundle, latestDir).length > 0) {
    return { state: "invalid", grade: null };
  }
  const timestamp = String(bundle.timestamp);
  const proofTimeMs = Date.parse(timestamp);
  if (Number.isNaN(proofTimeMs)) {
    return { state: "invalid", grade: null };
  }

  const grade = readGradeVerdict(latestDir, proofTimeMs);
  if (bundle.overallStatus !== "PASS") {
    return { state: "failing", timestamp, grade };
  }
  if (bundle.workTreeFingerprint === undefined) {
    return { state: "unfingerprinted", timestamp, grade };
  }
  if (bundle.workTreeFingerprint !== workTreeFingerprint) {
    return { state: "stale", timestamp, grade };
  }
  if (Array.isArray(bundle.filteredFlows) && bundle.filteredFlows.length > 0) {
    return { state: "partial", timestamp, grade: null };
  }
  return { state: "passing", timestamp, grade };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function describeGit(git: RepoGitFacts): string[] {
  if (!git.isGitRepo) return ["Not a git repository."];
  const signals: string[] = [];
  const where = git.branch === null ? "Detached HEAD" : `On branch \`${git.branch}\``;
  const role =
    git.branch !== null && git.branch === git.defaultBranch
      ? " (the default branch)"
      : git.defaultBranch
        ? ` (default branch is \`${git.defaultBranch}\`)`
        : "";
  signals.push(`${where}${role}${git.hasCommits ? "" : ", with no commits yet"}${git.linkedWorktree ? ", in a linked worktree" : ""}.`);
  signals.push(
    git.uncommittedFiles > 0 ? `${plural(git.uncommittedFiles, "uncommitted file")}.` : "Working tree is clean."
  );
  if (git.baseRef) {
    signals.push(`Commits compared with \`${git.baseRef}\`: ${git.commitsAhead} ahead, ${git.commitsBehind} behind.`);
  } else if (git.hasCommits && git.defaultBranch === null) {
    signals.push(
      "The default branch could not be determined (no `origin/HEAD`, `main`, or `master`), so this branch's commits were not compared with it."
    );
  }
  if (git.upstreamGone) {
    signals.push(
      git.commitsAhead > 0 && !git.workInBase
        ? `The upstream branch was deleted on the remote, but this branch's commits are not in \`${git.baseRef ?? "the base"}\`; do not delete it unless that work is no longer wanted.`
        : "The upstream branch was deleted on the remote, which usually means its PR was merged or closed."
    );
  }
  return signals;
}

function describeProof(proof: ProofFacts): string[] {
  const proofPath = "`.verify/artifacts/latest/proof.md`";
  const signals: string[] = [];
  switch (proof.state) {
    case "missing":
      signals.push(`No Proof Bundle at ${proofPath}.`);
      break;
    case "invalid":
      signals.push(`The Proof Bundle beside ${proofPath} is unreadable or fails validation.`);
      break;
    case "failing":
      signals.push(`The latest Proof Bundle (${proofPath}) is failing.`);
      break;
    case "partial":
      signals.push(
        `Latest Proof Bundle (${proofPath}) only ran filtered flows; run full verify:runtime before pb-grade.`
      );
      break;
    case "unfingerprinted":
      signals.push(
        `The latest Proof Bundle (${proofPath}) records no work-tree fingerprint (it was written by an older potetobuild or outside a git work tree), so it cannot be matched to the current files.`
      );
      break;
    case "stale":
      signals.push(
        `The latest Proof Bundle passed at ${proof.timestamp ?? "an unknown time"}, but the work tree has changed since then (a file was edited, added, or deleted).`
      );
      break;
    case "passing":
      signals.push(`The latest Proof Bundle (${proofPath}) passes and the work tree is unchanged since it was written.`);
      break;
  }
  if (proof.state === "passing") {
    signals.push(
      proof.grade === null
        ? "No independent grade written after this Proof Bundle is recorded (`.verify/artifacts/latest/grade.json`)."
        : `Independent grade recorded: ${proof.grade}.`
    );
  }
  return signals;
}

function describeDoors(
  doors: DoorEvaluationResult | null,
  doorsError: string | null
): { signals: string[]; warning: string | null } {
  if (doorsError) {
    return {
      signals: ["One-way doors: not checked."],
      warning: `One-way doors were not checked: ${doorsError}. Fix \`.verify/one-way-doors.yml\` before opening a PR, because high-risk changes are not being flagged.`,
    };
  }
  if (!doors) return { signals: [], warning: null };
  if (doors.classification === "TWO_WAY_DOOR") {
    return { signals: [`One-way doors: TWO_WAY_DOOR (${plural(doors.checkedFiles, "changed file")} checked).`], warning: null };
  }
  const flagged = [...new Set(doors.matches.map((m) => m.file))];
  const shown = flagged.slice(0, 5).map((file) => `\`${file}\``).join(", ");
  const more = flagged.length > 5 ? `, and ${flagged.length - 5} more` : "";
  return {
    signals: [`One-way doors: HUMAN_REVIEW_REQUIRED (${plural(flagged.length, "flagged file")}).`],
    warning: `HUMAN_REVIEW_REQUIRED: this change touches one-way doors (${shown}${more}). A human must review it and add the \`one-way-door-approved\` label to the PR before it can merge.`,
  };
}

function describeUpgrade(upgrade: UpgradeFacts | null | undefined): { signals: string[]; warning: string | null } {
  if (!upgrade?.needsUpgrade || upgrade.gaps.length === 0) return { signals: [], warning: null };
  const ids = upgrade.gaps.map((gap) => `\`${gap.id}\``).join(", ");
  return {
    signals: [`Upgrade check: ${plural(upgrade.gaps.length, "gap")} behind this potetobuild CLI (${ids}).`],
    warning: `This repo's potetobuild setup is behind this CLI (${plural(upgrade.gaps.length, "gap")}: ${ids}). Run \`pb-upgrade\` on a standalone PR before starting new fixes or features.`,
  };
}

type CoreStatus = Omit<RepoStatus, "signals" | "doorWarning" | "upgradeWarning" | "facts">;

function classifyUnbootstrapped(files: RepoFileFacts, git: RepoGitFacts): CoreStatus {
  const needsBootstrap: CoreStatus = {
    stage: "needs-bootstrap",
    summary: "The project has code but no potetobuild verification environment yet.",
    nextStep: "Run `pb-bootstrap` on a new branch (for example `chore/potetobuild-bootstrap`).",
    thread: { action: "fresh", detail: "start `pb-bootstrap` on its own branch so setup lands as one reviewable PR." },
  };
  if (files.hasPackageJson) return needsBootstrap;
  if (files.specFiles.length > 0) {
    return {
      stage: "spec-only",
      summary: "A spec exists but there is no runnable project yet.",
      nextStep: `Scaffold a minimal runnable skeleton from \`${files.specFiles[0]}\` (framework, \`package.json\`, one working route or command) and commit it on the default branch.`,
      thread: { action: "fresh", detail: "start the scaffold from the saved spec instead of this conversation." },
    };
  }
  if (files.hasProjectFiles) return needsBootstrap;
  return {
    stage: "empty-repo",
    summary: "Nothing is here yet: no spec, no project, no verification environment.",
    nextStep: `${git.isGitRepo ? "Write" : "Run `git init -b main`, then write"} the product spec to \`docs/PRD.md\` (goals, users, stack, 3-5 core user flows, high-risk areas).`,
    thread: { action: "stay", detail: "brainstorm and save the spec here; nothing needs to carry over yet." },
  };
}

function classifyBootstrapped(facts: RepoStatusFacts): CoreStatus {
  const { git, proof } = facts;
  const branchLabel = git.branch === null ? "this detached HEAD" : `\`${git.branch}\``;
  const defaultLabel = git.defaultBranch ? `\`${git.defaultBranch}\`` : "the default branch";
  const onDefault = git.branch !== null && git.branch === git.defaultBranch;

  if (!git.isGitRepo) {
    return {
      stage: "needs-verify",
      summary: "The project is bootstrapped but not tracked by git, so no change can be confirmed as verified.",
      nextStep: "Run `git init -b main` and commit the current files so changes can be tracked, then run `pb-verify`.",
      thread: { action: "stay", detail: "finish setting up version control here." },
    };
  }

  const dirty = git.uncommittedFiles > 0;
  const merged =
    git.baseRef !== null &&
    (git.commitsAhead > 0 ? git.workInBase : git.upstreamGone || (git.commitsBehind > 0 && !git.tipOnBaseMainline));
  if (!dirty && !onDefault && git.branch !== null && merged) {
    return {
      stage: "merged-cleanup",
      summary: `Everything on ${branchLabel} is already in \`${git.baseRef ?? "the base"}\`.`,
      nextStep: `Switch to ${defaultLabel}, fast-forward it (\`git pull --ff-only\`), and delete the merged branch ${branchLabel}${git.linkedWorktree ? " together with this worktree" : ""}.`,
      thread: { action: "fresh", detail: "this work is finished; start the next task in a new thread and branch after cleanup." },
    };
  }

  if (!dirty && git.commitsAhead === 0) {
    if (git.hasCommits && git.baseRef === null && git.defaultBranch === null) {
      return {
        stage: "ready-for-task",
        summary:
          "The working tree is clean, but the default branch could not be determined, so commits on this branch cannot be told apart from finished work.",
        nextStep:
          "Run `potetobuild status --base <default-branch>` (or `git remote set-head origin -a` once) so the stage reflects this branch's commits.",
        thread: { action: "stay", detail: "nothing needs to carry over until the base is known." },
      };
    }
    if (git.branch === null) {
      return {
        stage: "ready-for-task",
        summary: "HEAD is detached with no changes.",
        nextStep: `Switch to ${defaultLabel} and start the next task on a new branch.`,
        thread: { action: "fresh", detail: "use one new thread and branch per task." },
      };
    }
    if (!onDefault) {
      return {
        stage: "ready-for-task",
        summary: `${branchLabel} is clean and has no changes yet.`,
        nextStep:
          git.commitsBehind > 0
            ? `Update ${branchLabel} from \`${git.baseRef ?? "its base"}\` (it is ${plural(git.commitsBehind, "commit")} behind), then build the task and run \`pb-verify\`.`
            : `Build the task on ${branchLabel}, then run \`pb-verify\`.`,
        thread: { action: "stay", detail: "this branch is already set up for the task." },
      };
    }
    return {
      stage: "ready-for-task",
      summary: "The default branch is clean and bootstrapped.",
      nextStep:
        git.commitsBehind > 0
          ? `Fast-forward ${defaultLabel} to \`${git.baseRef ?? "its remote"}\` (\`git pull --ff-only\`), then start the next task on a new branch.`
          : `Pick the next task and start it on a new branch off ${defaultLabel}.`,
      thread: { action: "fresh", detail: "use one new thread and branch per task." },
    };
  }

  if (proof.state === "partial") {
    return {
      stage: "needs-verify",
      summary: "The latest Proof Bundle passed but ran only some runtime flows, so it does not cover the whole change.",
      nextStep:
        "Run full `pb-verify` (`npm run verify:runtime` without `--flow`, then check `.verify/artifacts/latest/proof.md`) before `pb-grade`.",
      thread: { action: "stay", detail: "the thread that built the change should verify it." },
    };
  }

  if (proof.state !== "passing") {
    return {
      stage: "needs-verify",
      summary: "There are changes that no fresh, passing Proof Bundle covers.",
      nextStep: "Run `pb-verify` (`npm run verify:static`, `npm run verify:runtime`, then check `.verify/artifacts/latest/proof.md`).",
      thread: { action: "stay", detail: "the thread that built the change should verify it." },
    };
  }

  if (proof.grade !== "PASS") {
    return {
      stage: "needs-grade",
      summary: "The change is verified but has not passed an independent review.",
      nextStep:
        proof.grade === "CHANGES_REQUIRED"
          ? "Fix the findings from the last grade (CHANGES_REQUIRED), then re-run `pb-verify` and `pb-grade`."
          : "Run `pb-grade` for an independent cross-model review of this change.",
      thread: { action: "stay", detail: "`pb-grade` dispatches its own fresh reviewer from here." },
    };
  }

  const commitFirst = dirty ? "Commit the verified changes, then push" : "Push";
  return {
    stage: "ready-for-pr",
    summary: "The change is verified and independently graded.",
    nextStep:
      onDefault || git.branch === null
        ? `Move this work to a feature branch, then push it and open a pull request against ${defaultLabel} (ask the owner before pushing).`
        : `${commitFirst} ${branchLabel} and open a pull request against ${defaultLabel} (ask the owner before pushing).`,
    thread: { action: "stay", detail: "open the PR from the thread that holds the proof and grade." },
  };
}

/**
 * Classify the workflow stage of a repository from observed facts and recommend the single next step.
 */
export function classifyRepoStatus(facts: RepoStatusFacts): RepoStatus {
  const { files, git } = facts;
  const core = files.hasVerifyDir ? classifyBootstrapped(facts) : classifyUnbootstrapped(files, git);

  const signals = describeGit(git);
  signals.push(
    files.specFiles.length > 0 ? `Spec found: ${files.specFiles.map((f) => `\`${f}\``).join(", ")}.` : "No spec found (`docs/PRD.md` or `docs/spec.md`)."
  );
  signals.push(
    files.hasPackageJson
      ? "`package.json` is present."
      : files.hasProjectFiles
        ? "There is no package.json, but other project files are present."
        : "There is no package.json."
  );
  signals.push(files.hasVerifyDir ? "`.verify/` is present (bootstrapped)." : "`.verify/` config is missing (not bootstrapped).");

  const hasWork = git.isGitRepo && (git.uncommittedFiles > 0 || git.commitsAhead > 0);
  const tracksWork = files.hasVerifyDir && hasWork && core.stage !== "merged-cleanup";
  if (tracksWork) {
    signals.push(...describeProof(facts.proof));
    if (git.branch !== null && git.branch === git.defaultBranch) {
      signals.push("These changes sit on the default branch; move them to a feature branch before opening a PR.");
    }
  }
  const doors = describeDoors(tracksWork ? facts.doors : null, tracksWork ? facts.doorsError : null);
  signals.push(...doors.signals);
  const upgrade = describeUpgrade(files.hasVerifyDir ? facts.upgrade : null);
  signals.push(...upgrade.signals);

  return { ...core, signals, doorWarning: doors.warning, upgradeWarning: upgrade.warning, facts };
}

/**
 * Render a concise plain-English status report for terminal output.
 */
export function renderRepoStatusText(status: RepoStatus): string {
  const lines = [
    `Stage: ${status.stage}`,
    status.summary,
    "",
    "Signals:",
    ...status.signals.map((signal) => `  - ${signal}`),
    "",
    `Next step: ${status.nextStep}`,
    `Thread: ${status.thread.action === "stay" ? "stay in the current thread" : "open a fresh thread"} — ${status.thread.detail}`,
  ];
  if (status.doorWarning) {
    lines.push(`Warning: ${status.doorWarning}`);
  }
  if (status.upgradeWarning) {
    lines.push(`Upgrade warning: ${status.upgradeWarning}`);
  }
  return lines.join("\n");
}
