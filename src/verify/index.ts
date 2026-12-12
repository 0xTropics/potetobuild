import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type ProofArtifact,
  type ProofBundle,
  type ProofCheckResult,
  isSubpath,
  renderProofMarkdown,
  validateProofBundle,
} from "../core/proof.js";
import { isProofArtifactPath } from "../core/status.js";

export {
  type RuntimeEnvCheckOptions,
  type RuntimeEnvCheckResult,
  type RuntimeEnvViolation,
  assertSafeRuntimeEnv,
  checkRuntimeEnv,
} from "../core/env-guard.js";

export interface ManagedProcessOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  inheritEnv?: boolean;
  logFile: string;
}

export interface ManagedProcessHandle {
  pid: number;
  cmd: string;
  logFile: string;
  child: ChildProcess;
  exited: boolean;
  exitCode: number | null;
}

export interface WaitForHttpOptions {
  timeoutMs?: number;
  intervalMs?: number;
  validateBody?: (body: string, response: Response) => boolean;
  process?: ManagedProcessHandle;
}

const VALID_RUN_ID_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Spawn a child process in its own process group and log stdout/stderr to `logFile`.
 */
export function startManagedProcess(
  cmd: string,
  args: string[],
  options: ManagedProcessOptions
): ManagedProcessHandle {
  const absLogFile = path.resolve(options.logFile);
  fs.mkdirSync(path.dirname(absLogFile), { recursive: true });
  try {
    const logStat = fs.lstatSync(absLogFile);
    if (logStat.isSymbolicLink()) {
      throw new Error(`Refusing to open symlinked log file '${absLogFile}'.`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const openFlags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_APPEND |
    (fs.constants.O_NOFOLLOW ?? 0);
  const logFd = fs.openSync(absLogFile, openFlags, 0o644);

  let spawnEnv: NodeJS.ProcessEnv;
  if (options.inheritEnv === false || options.env) {
    const baseEnv: NodeJS.ProcessEnv = options.inheritEnv === false ? {} : { ...process.env };
    for (const [k, v] of Object.entries(options.env ?? {})) {
      if (v === undefined) {
        delete baseEnv[k];
      } else {
        baseEnv[k] = v;
      }
    }
    spawnEnv = baseEnv;
  } else {
    spawnEnv = process.env;
  }

  const child = spawn(cmd, args, {
    cwd: options.cwd,
    env: spawnEnv,
    detached: process.platform !== "win32",
    stdio: ["ignore", logFd, logFd],
  });

  if (!child.pid) {
    fs.closeSync(logFd);
    throw new Error(`Failed to spawn managed process '${cmd} ${args.join(" ")}'`);
  }

  const handle: ManagedProcessHandle = {
    pid: child.pid,
    cmd,
    logFile: options.logFile,
    child,
    exited: false,
    exitCode: null,
  };

  child.once("exit", (code) => {
    handle.exited = true;
    handle.exitCode = code;
  });

  child.once("close", () => {
    try {
      fs.closeSync(logFd);
    } catch {
      return;
    }
  });

  return handle;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessGroupAlive(pgid: number): boolean {
  if (process.platform === "win32") return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function signalProcessGroup(handle: ManagedProcessHandle, signal: NodeJS.Signals): void {
  if (process.platform !== "win32") {
    try {
      process.kill(-handle.pid, signal);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") {
        throw err;
      }
    }
  }
  try {
    handle.child.kill(signal);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

/**
 * Stop the entire managed process group spawned by `startManagedProcess` (SIGTERM then SIGKILL).
 */
export async function stopManagedProcess(handle: ManagedProcessHandle, graceMs = 3000): Promise<void> {
  const initialGroupAlive = process.platform !== "win32" && isProcessGroupAlive(handle.pid);
  if (handle.exited && !initialGroupAlive) return;

  signalProcessGroup(handle, "SIGTERM");

  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    const stillAlive = !handle.exited || (process.platform !== "win32" && isProcessGroupAlive(handle.pid));
    if (!stillAlive) return;
    await sleep(40);
  }

  signalProcessGroup(handle, "SIGKILL");
  const killDeadline = Date.now() + 1000;
  while (Date.now() < killDeadline) {
    const stillAlive = !handle.exited || (process.platform !== "win32" && isProcessGroupAlive(handle.pid));
    if (!stillAlive) return;
    await sleep(30);
  }
}

function sleepWithEarlyExit(ms: number, proc?: ManagedProcessHandle): Promise<void> {
  if (!proc) return sleep(ms);
  if (proc.exited) return Promise.resolve();
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      proc.child.off("exit", onExit);
      resolve();
    }, ms);
    proc.child.once("exit", onExit);
  });
}

function assertProcessAlive(url: string, proc?: ManagedProcessHandle): void {
  if (proc?.exited) {
    throw new Error(
      `Managed process '${proc.cmd}' (pid ${proc.pid}) exited early with code ${String(proc.exitCode)} while waiting for ${url}. Log: ${proc.logFile}`
    );
  }
}

/**
 * Poll `url` until it returns HTTP 2xx and passes an optional response-body predicate.
 */
export async function waitForHttpReady(url: string, options: WaitForHttpOptions = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const intervalMs = options.intervalMs ?? 150;
  const deadline = Date.now() + timeoutMs;
  let lastReason = "no response received";

  while (Date.now() < deadline) {
    assertProcessAlive(url, options.process);
    const abortCtrl = new AbortController();
    const timeoutSignal = AbortSignal.timeout(Math.min(3000, Math.max(500, deadline - Date.now())));
    const onEarlyExit = () => abortCtrl.abort(new Error("managed process exited"));
    options.process?.child.once("exit", onEarlyExit);
    if (options.process?.exited) {
      options.process.child.off("exit", onEarlyExit);
      assertProcessAlive(url, options.process);
    }
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([timeoutSignal, abortCtrl.signal]),
      });
      const body = await response.text();
      if (response.ok && (!options.validateBody || options.validateBody(body, response))) {
        return;
      }
      lastReason = `HTTP ${response.status} failed readiness predicate`;
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
    } finally {
      options.process?.child.off("exit", onEarlyExit);
    }
    assertProcessAlive(url, options.process);
    await sleepWithEarlyExit(intervalMs, options.process);
  }

  assertProcessAlive(url, options.process);
  throw new Error(`Timed out waiting for ${url} after ${timeoutMs}ms (${lastReason})`);
}

/**
 * Poll a managed process log file until `pattern` matches and return the RegExp match.
 */
export async function waitForLogPattern(
  logFile: string,
  pattern: RegExp,
  timeoutMs = 10000
): Promise<RegExpExecArray> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(logFile)) {
      const content = fs.readFileSync(logFile, "utf8");
      const match = pattern.exec(content);
      if (match) return match;
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for log pattern ${String(pattern)} in ${logFile}`);
}

export interface ParsedRuntimeArgs {
  flows: string[];
  listFlows: boolean;
}

const FLOW_VALUE_HINT =
  "--flow requires a flow name, for example `--flow checkout` or `--flow checkout,login`; run with --list-flows to see the available flows.";

/**
 * Parse runtime-harness arguments (default `process.argv.slice(2)`): `--flow <name>`, `--flow=<name>`,
 * comma-separated or repeated `--flow` values, and `--list-flows`. Other arguments are ignored.
 */
export function parseRuntimeArgs(argv: readonly string[] = process.argv.slice(2)): ParsedRuntimeArgs {
  const flows: string[] = [];
  let listFlows = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--list-flows") {
      listFlows = true;
      continue;
    }
    let value: string | undefined;
    if (arg === "--flow") {
      value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(FLOW_VALUE_HINT);
      i++;
    } else if (arg.startsWith("--flow=")) {
      value = arg.slice("--flow=".length);
    } else {
      continue;
    }
    const names = value
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    if (names.length === 0) throw new Error(FLOW_VALUE_HINT);
    for (const name of names) {
      if (!flows.includes(name)) flows.push(name);
    }
  }
  return { flows, listFlows };
}

export interface RuntimeFlowSpec {
  id: string;
  name?: string;
}

function slugifyFlowName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function flowMatches(flow: RuntimeFlowSpec, requested: string): boolean {
  const wanted = requested.trim().toLowerCase();
  if (flow.id.trim().toLowerCase() === wanted) return true;
  if (flow.name === undefined) return false;
  return flow.name.trim().toLowerCase() === wanted || slugifyFlowName(flow.name) === wanted;
}

/**
 * Pick the flows named in `requested` (case-insensitive match on `id`, `name`, or slugified `name`), keeping
 * the order of `available`. An empty request selects every flow. `filtered` is true when some flows were left
 * out. Throws on an unknown flow, listing the available ids.
 */
export function selectRuntimeFlows<T extends RuntimeFlowSpec>(
  available: readonly T[],
  requested: readonly string[]
): { selected: T[]; filtered: boolean } {
  if (requested.length === 0) return { selected: [...available], filtered: false };

  const chosen = new Set<T>();
  for (const name of requested) {
    const matches = available.filter((flow) => flowMatches(flow, name));
    if (matches.length === 0) {
      const known =
        available.length > 0
          ? `Available flows: ${available.map((flow) => flow.id).join(", ")}.`
          : "No flows are configured yet.";
      throw new Error(`Unknown runtime flow "${name}". ${known} Run with --list-flows to see them.`);
    }
    for (const flow of matches) chosen.add(flow);
  }
  const selected = available.filter((flow) => chosen.has(flow));
  return { selected, filtered: selected.length < available.length };
}

export interface ProofRunController {
  runId: string;
  runDir: string;
  saveArtifact: (
    relPath: string,
    content: string | Buffer,
    label: string,
    kind: ProofArtifact["kind"]
  ) => string;
  registerArtifact: (relPath: string, label: string, kind: ProofArtifact["kind"]) => string;
  addCheck: (check: ProofCheckResult) => void;
  finalize: (meta?: {
    doorsStatus?: ProofBundle["doorsStatus"];
    doorsReasons?: string[];
    flowDiagram?: string;
    summary?: string;
    filteredFlows?: string[];
  }) => {
    bundle: ProofBundle;
    proofJsonPath: string;
    proofMdPath: string;
  };
}

function assertLatestWritable(absBase: string): void {
  const latestLink = path.join(absBase, "latest");
  try {
    const existing = fs.lstatSync(latestLink);
    if (existing.isDirectory() && !existing.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite non-symlink directory at ${latestLink}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

function assertSafeWriteTarget(runDir: string, target: string): void {
  if (!isSubpath(runDir, target) || path.resolve(target) === path.resolve(runDir)) {
    throw new Error(`Artifact target '${target}' must be a file path inside '${runDir}'.`);
  }
  const realRunDir = fs.realpathSync(runDir);

  let existingTargetStat: fs.Stats | null = null;
  try {
    existingTargetStat = fs.lstatSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (existingTargetStat?.isSymbolicLink()) {
    throw new Error(`Refusing to write artifact through symlink '${target}'.`);
  }

  let cursor = path.dirname(target);
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const realAncestor = fs.realpathSync(cursor);
  if (!isSubpath(realRunDir, realAncestor)) {
    throw new Error(`Refusing to write artifact into symlinked path escaping '${runDir}' (${realAncestor}).`);
  }
}

function updateLatestSymlink(absBase: string, runId: string): void {
  const latestLink = path.join(absBase, "latest");
  try {
    const existing = fs.lstatSync(latestLink);
    if (existing.isSymbolicLink() || existing.isFile()) {
      fs.unlinkSync(latestLink);
    } else if (existing.isDirectory()) {
      throw new Error(`Refusing to overwrite non-symlink directory at ${latestLink}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  try {
    fs.symlinkSync(runId, latestLink, "dir");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
  }
}

const GIT_LIST_MAX_BUFFER = 512 * 1024 * 1024;
const HASH_CHUNK_BYTES = 1024 * 1024;

function hashFileContent(absPath: string): string {
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const fd = fs.openSync(absPath, "r");
  try {
    let bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
    while (bytesRead > 0) {
      hash.update(chunk.subarray(0, bytesRead));
      bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function describeWorkTreeEntry(absPath: string): string | null {
  try {
    const stat = fs.lstatSync(absPath);
    if (stat.isSymbolicLink()) return `link:${fs.readlinkSync(absPath)}`;
    if (stat.isFile()) return `file:${hashFileContent(absPath)}`;
    return "other";
  } catch {
    return null;
  }
}

/**
 * Hash the path and content of every tracked or untracked, non-ignored file in the git work tree containing
 * `dir`, leaving out Proof Bundle artifacts. Two calls return the same value exactly when no such file was
 * edited, added, renamed, or deleted in between; committing, staging, and file timestamps do not affect it.
 * Symlinks are recorded by target and submodule directories by presence only. Returns null outside a git
 * work tree or when git is unavailable.
 */
export function computeWorkTreeFingerprint(dir: string): string | null {
  const git = (cwd: string, gitArgs: string[]): string =>
    execFileSync("git", gitArgs, {
      cwd,
      encoding: "utf8",
      maxBuffer: GIT_LIST_MAX_BUFFER,
      stdio: ["ignore", "pipe", "ignore"],
    });

  let root: string;
  let listed: string[];
  try {
    root = git(dir, ["rev-parse", "--show-toplevel"]).trim();
    if (!root) return null;
    listed = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0");
  } catch {
    return null;
  }

  const digest = createHash("sha256");
  for (const rel of [...new Set(listed)].sort()) {
    if (!rel || isProofArtifactPath(rel)) continue;
    const entry = describeWorkTreeEntry(path.join(root, rel));
    if (entry !== null) digest.update(`${rel}\0${entry}\n`);
  }
  return digest.digest("hex");
}

/**
 * Initialize a persisted proof run directory and update `<baseArtifactsDir>/latest` on finalize.
 * `finalize` records the work tree's content fingerprint so `potetobuild status` can tell whether the
 * files have changed since the proof was written.
 */
export function createProofRun(
  baseArtifactsDir: string,
  repoName: string,
  explicitRunId?: string
): ProofRunController {
  if (explicitRunId !== undefined) {
    if (!VALID_RUN_ID_RE.test(explicitRunId) || explicitRunId === "." || explicitRunId === "..") {
      throw new Error(
        `Invalid runId '${explicitRunId}': must match /^[A-Za-z0-9._-]+$/ and must not be '.' or '..'.`
      );
    }
  }

  const absBase = path.resolve(baseArtifactsDir);
  fs.mkdirSync(absBase, { recursive: true });
  const runId = explicitRunId ?? new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.resolve(absBase, runId);
  if (!isSubpath(absBase, runDir) || runDir === absBase) {
    throw new Error(`runDir '${runDir}' must resolve inside '${absBase}'.`);
  }
  try {
    const existingRunStat = fs.lstatSync(runDir);
    if (existingRunStat.isSymbolicLink()) {
      throw new Error(`Refusing to use symlinked runDir '${runDir}'.`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  fs.mkdirSync(runDir, { recursive: true });
  const realBase = fs.realpathSync(absBase);
  const realRunDir = fs.realpathSync(runDir);
  if (!isSubpath(realBase, realRunDir) || realRunDir === realBase) {
    throw new Error(`runDir '${runDir}' resolves outside '${absBase}' (${realRunDir}).`);
  }

  const checks: ProofCheckResult[] = [];
  const artifacts: ProofArtifact[] = [];

  function resolveInsideRunDir(relPath: string): string {
    const resolved = path.resolve(runDir, relPath);
    if (!isSubpath(runDir, resolved)) {
      throw new Error(`Artifact path '${relPath}' must stay inside '${runDir}'`);
    }
    return resolved;
  }

  return {
    runId,
    runDir,

    saveArtifact(relPath, content, label, kind) {
      const target = resolveInsideRunDir(relPath);
      assertSafeWriteTarget(runDir, target);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
      artifacts.push({ label, path: relPath, kind });
      return target;
    },

    registerArtifact(relPath, label, kind) {
      const target = resolveInsideRunDir(relPath);
      assertSafeWriteTarget(runDir, target);
      artifacts.push({ label, path: relPath, kind });
      return target;
    },

    addCheck(check) {
      checks.push(check);
    },

    finalize(meta = {}) {
      const overallStatus =
        !checks.some((c) => c.status === "FAIL") && checks.some((c) => c.status === "PASS") ? "PASS" : "FAIL";
      const workTreeFingerprint = computeWorkTreeFingerprint(absBase);
      const bundle: ProofBundle = {
        version: 1,
        runId,
        timestamp: new Date().toISOString(),
        repoName,
        overallStatus,
        ...(workTreeFingerprint ? { workTreeFingerprint } : {}),
        ...(meta.doorsStatus ? { doorsStatus: meta.doorsStatus } : {}),
        ...(meta.doorsReasons && meta.doorsReasons.length > 0 ? { doorsReasons: meta.doorsReasons } : {}),
        ...(meta.flowDiagram !== undefined ? { flowDiagram: meta.flowDiagram } : {}),
        ...(meta.filteredFlows && meta.filteredFlows.length > 0 ? { filteredFlows: meta.filteredFlows } : {}),
        ...(meta.summary ? { summary: meta.summary } : {}),
        checks,
        artifacts,
      };

      const validationErrors = validateProofBundle(bundle, runDir);
      if (validationErrors.length > 0) {
        throw new Error(`Proof bundle validation failed:\n${validationErrors.join("\n")}`);
      }

      assertLatestWritable(absBase);

      const proofJsonPath = path.join(runDir, "proof.json");
      const proofMdPath = path.join(runDir, "proof.md");
      assertSafeWriteTarget(runDir, proofJsonPath);
      assertSafeWriteTarget(runDir, proofMdPath);
      fs.writeFileSync(proofJsonPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
      fs.writeFileSync(proofMdPath, renderProofMarkdown(bundle), "utf8");
      updateLatestSymlink(absBase, runId);

      return { bundle, proofJsonPath, proofMdPath };
    },
  };
}
