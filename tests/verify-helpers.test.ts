import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSafeRuntimeEnv,
  checkRuntimeEnv,
  computeWorkTreeFingerprint,
  createProofRun,
  parseRuntimeArgs,
  selectRuntimeFlows,
  startManagedProcess,
  stopManagedProcess,
  waitForHttpReady,
  waitForLogPattern,
} from "../src/verify/index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-verify-"));
  tempDirs.push(dir);
  return dir;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("verify runtime helpers", () => {
  it("updates latest symlink only on finalize and rejects runId traversal", () => {
    const baseDir = makeTempDir();

    expect(() => createProofRun(baseDir, "demo-repo", "../../escape")).toThrow(/Invalid runId/);
    expect(() => createProofRun(baseDir, "demo-repo", "..")).toThrow(/Invalid runId/);

    const run = createProofRun(baseDir, "demo-repo", "run-test-1");
    expect(fs.existsSync(path.join(baseDir, "latest"))).toBe(false);

    run.saveArtifact("shot.png", Buffer.from("PNG"), "Sample screenshot", "screenshot");
    run.addCheck({
      id: "smoke",
      name: "Smoke check",
      kind: "runtime",
      status: "PASS",
      redObserved: "Failed before fix",
      greenObserved: "Passed after fix",
    });

    const finalized = run.finalize({
      doorsStatus: "TWO_WAY_DOOR",
      summary: "All checks green",
    });

    expect(finalized.bundle.overallStatus).toBe("PASS");
    expect(fs.existsSync(finalized.proofJsonPath)).toBe(true);
    expect(fs.existsSync(finalized.proofMdPath)).toBe(true);
    expect(fs.readFileSync(finalized.proofMdPath, "utf8")).toContain("Smoke check");
    expect(fs.lstatSync(path.join(baseDir, "latest")).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(path.join(baseDir, "latest"))).toBe("run-test-1");
  });

  it("fingerprints work-tree content and records it in the Proof Bundle", () => {
    const outside = makeTempDir();
    expect(computeWorkTreeFingerprint(outside)).toBeNull();
    const outsideRun = createProofRun(path.join(outside, "artifacts"), "demo");
    outsideRun.addCheck({ id: "c", name: "Check", kind: "runtime", status: "PASS" });
    expect(outsideRun.finalize().bundle.workTreeFingerprint).toBeUndefined();

    const repo = makeTempDir();
    const git = (...args: string[]): void => {
      execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    };
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    fs.writeFileSync(path.join(repo, ".gitignore"), ".verify/artifacts/\nignored.log\n");
    fs.mkdirSync(path.join(repo, "src"));
    const tracked = path.join(repo, "src", "a.ts");
    fs.writeFileSync(tracked, "export const a = 1;\n");
    git("add", "-A");
    git("commit", "-m", "initial");

    const base = computeWorkTreeFingerprint(repo);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(computeWorkTreeFingerprint(path.join(repo, "src"))).toBe(base);

    const run = createProofRun(path.join(repo, ".verify", "artifacts"), "demo");
    run.saveArtifact("log.txt", "log", "Log", "log");
    run.addCheck({ id: "c", name: "Check", kind: "runtime", status: "PASS" });
    expect(run.finalize().bundle.workTreeFingerprint).toBe(base);
    expect(computeWorkTreeFingerprint(repo)).toBe(base);

    fs.writeFileSync(path.join(repo, "ignored.log"), "noise\n");
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(tracked, later, later);
    expect(computeWorkTreeFingerprint(repo)).toBe(base);

    fs.writeFileSync(tracked, "export const a = 2;\n");
    const edited = computeWorkTreeFingerprint(repo);
    expect(edited).not.toBe(base);
    git("commit", "-am", "edit");
    expect(computeWorkTreeFingerprint(repo)).toBe(edited);
    fs.writeFileSync(tracked, "export const a = 1;\n");
    expect(computeWorkTreeFingerprint(repo)).toBe(base);

    const untracked = path.join(repo, "src", "b.ts");
    fs.writeFileSync(untracked, "export const b = 1;\n");
    const withUntracked = computeWorkTreeFingerprint(repo);
    expect(withUntracked).not.toBe(base);
    git("add", "-A");
    expect(computeWorkTreeFingerprint(repo)).toBe(withUntracked);
    fs.renameSync(untracked, path.join(repo, "src", "c.ts"));
    expect(computeWorkTreeFingerprint(repo)).not.toBe(withUntracked);
    fs.rmSync(path.join(repo, "src", "c.ts"));
    expect(computeWorkTreeFingerprint(repo)).toBe(base);

    fs.symlinkSync("a.ts", path.join(repo, "src", "link.ts"));
    const linked = computeWorkTreeFingerprint(repo);
    expect(linked).not.toBe(base);
    fs.rmSync(path.join(repo, "src", "link.ts"));
    fs.symlinkSync("missing.ts", path.join(repo, "src", "link.ts"));
    expect(computeWorkTreeFingerprint(repo)).not.toBe(linked);
  });

  it("spawns and cleanly stops a managed HTTP server process", async () => {
    const dir = makeTempDir();
    const logFile = path.join(dir, "server.log");
    const serverScript = path.join(dir, "srv.mjs");
    fs.writeFileSync(
      serverScript,
      `
import http from "node:http";
const srv = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<html><body>READY_MARKER</body></html>");
});
srv.listen(0, "127.0.0.1", () => {
  const addr = srv.address();
  console.log("LISTENING:" + addr.port);
});
`,
      "utf8"
    );

    const proc = startManagedProcess(process.execPath, [serverScript], { cwd: dir, logFile });
    try {
      const match = await waitForLogPattern(logFile, /LISTENING:(\d+)/, 5000);
      const port = Number(match[1]);
      expect(port).toBeGreaterThan(0);

      await waitForHttpReady(`http://127.0.0.1:${port}`, {
        timeoutMs: 5000,
        validateBody: (body) => body.includes("READY_MARKER"),
      });

      const resp = await fetch(`http://127.0.0.1:${port}`);
      const text = await resp.text();
      expect(resp.status).toBe(200);
      expect(text).toContain("READY_MARKER");
    } finally {
      await stopManagedProcess(proc);
    }

    expect(proc.exited).toBe(true);
  });

  it("kills stubborn grandchildren in the process group even after parent exits on SIGTERM", async () => {
    const dir = makeTempDir();
    const logFile = path.join(dir, "grandchild.log");
    const parentScript = path.join(dir, "parent.mjs");
    const grandchildScript = path.join(dir, "grandchild.mjs");

    fs.writeFileSync(
      grandchildScript,
      `
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
console.log("GRANDCHILD_PID:" + process.pid);
`,
      "utf8"
    );

    fs.writeFileSync(
      parentScript,
      `
import { spawn } from "node:child_process";
const child = spawn(process.execPath, [${JSON.stringify(grandchildScript)}], { stdio: "inherit" });
process.on("SIGTERM", () => {
  process.exit(0);
});
setInterval(() => {}, 1000);
console.log("PARENT_STARTED:" + child.pid);
`,
      "utf8"
    );

    const proc = startManagedProcess(process.execPath, [parentScript], { cwd: dir, logFile });
    let grandchildPid = 0;
    try {
      const match = await waitForLogPattern(logFile, /GRANDCHILD_PID:(\d+)/, 5000);
      grandchildPid = Number(match[1]);
      expect(isPidAlive(grandchildPid)).toBe(true);
    } finally {
      await stopManagedProcess(proc, 200);
    }

    expect(proc.exited).toBe(true);
    expect(isPidAlive(grandchildPid)).toBe(false);
  });

  it("refuses artifact writes through symlinks and refuses overwriting a real latest directory", () => {
    const baseDir = makeTempDir();
    const outsideDir = makeTempDir();
    const run = createProofRun(baseDir, "demo-repo", "run-safe");

    const pwnedPath = path.join(outsideDir, "pwned.txt");
    fs.symlinkSync(pwnedPath, path.join(run.runDir, "escape-link.txt"));
    expect(() => run.saveArtifact("escape-link.txt", "BAD", "Escape", "log")).toThrow(/symlink/i);
    expect(fs.existsSync(pwnedPath)).toBe(false);

    fs.symlinkSync(outsideDir, path.join(run.runDir, "escape-dir"));
    expect(() => run.saveArtifact("escape-dir/nested.txt", "BAD", "Nested escape", "log")).toThrow(/escaping/i);
    expect(fs.existsSync(path.join(outsideDir, "nested.txt"))).toBe(false);

    fs.mkdirSync(path.join(baseDir, "latest"), { recursive: true });
    run.saveArtifact("ok.png", Buffer.from("PNG"), "Valid", "screenshot");
    run.addCheck({ id: "c1", name: "Valid check", kind: "runtime", status: "PASS" });

    expect(() => run.finalize({ doorsStatus: "TWO_WAY_DOOR" })).toThrow(/non-symlink directory/i);
    expect(fs.existsSync(path.join(run.runDir, "proof.json"))).toBe(false);
  });

  it("refuses symlinked runDir and symlinked proof.json/log targets", () => {
    const baseDir = makeTempDir();
    const outsideDir = makeTempDir();

    fs.symlinkSync(outsideDir, path.join(baseDir, "sym-run"));
    expect(() => createProofRun(baseDir, "demo-repo", "sym-run")).toThrow(/symlinked runDir/i);

    const run = createProofRun(baseDir, "demo-repo", "clean-run");
    const outsideProof = path.join(outsideDir, "pj.json");
    fs.symlinkSync(outsideProof, path.join(run.runDir, "proof.json"));
    run.saveArtifact("ok.png", Buffer.from("PNG"), "Valid", "screenshot");
    run.addCheck({ id: "c1", name: "Valid check", kind: "runtime", status: "PASS" });

    expect(() => run.finalize({ doorsStatus: "TWO_WAY_DOOR" })).toThrow(/symlink/i);
    expect(fs.existsSync(outsideProof)).toBe(false);

    const outsideLog = path.join(outsideDir, "proc.log");
    fs.symlinkSync(outsideLog, path.join(run.runDir, "proc.log"));
    expect(() =>
      startManagedProcess(process.execPath, ["-e", "process.exit(0)"], {
        cwd: run.runDir,
        logFile: path.join(run.runDir, "proc.log"),
      })
    ).toThrow(/symlinked log/i);
    expect(fs.existsSync(outsideLog)).toBe(false);
  });

  it("fails fast in waitForHttpReady against a hanging non-refusing TCP server when managed process exits and leaks no exit listeners", async () => {
    const dir = makeTempDir();
    const sockets = new Set<net.Socket>();
    const hangingServer = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => hangingServer.listen(0, "127.0.0.1", () => resolve()));

    try {
      const addr = hangingServer.address() as net.AddressInfo;
      const logFile = path.join(dir, "crash.log");
      const proc = startManagedProcess(
        process.execPath,
        ["-e", "setTimeout(() => { console.error('boom'); process.exit(23); }, 150);"],
        { cwd: dir, logFile }
      );

      const start = Date.now();
      await expect(
        waitForHttpReady(`http://127.0.0.1:${addr.port}`, {
          timeoutMs: 10000,
          intervalMs: 250,
          process: proc,
        })
      ).rejects.toThrow(/exited.*23/i);
      expect(Date.now() - start).toBeLessThan(2000);
      expect(proc.child.listenerCount("exit")).toBe(0);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => hangingServer.close(() => resolve()));
    }

    let requestCount = 0;
    const flakyServer = http.createServer((_req, res) => {
      requestCount++;
      if (requestCount < 3) {
        res.writeHead(503);
        res.end("not ready");
        return;
      }
      res.writeHead(200);
      res.end("ok");
    });
    await new Promise<void>((resolve) => flakyServer.listen(0, "127.0.0.1", () => resolve()));

    const liveProc = startManagedProcess(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      cwd: dir,
      logFile: path.join(dir, "live.log"),
    });
    try {
      const addr = flakyServer.address() as net.AddressInfo;
      const initialListeners = liveProc.child.listenerCount("exit");
      await waitForHttpReady(`http://127.0.0.1:${addr.port}`, {
        timeoutMs: 5000,
        intervalMs: 30,
        process: liveProc,
      });
      expect(requestCount).toBe(3);
      expect(liveProc.child.listenerCount("exit")).toBe(initialListeners);
    } finally {
      await stopManagedProcess(liveProc, 1000);
      await new Promise<void>((resolve) => flakyServer.close(() => resolve()));
    }
    expect(liveProc.child.listenerCount("exit")).toBe(0);
  });

  it("merges process.env by default in startManagedProcess, supports explicit env removal and inheritEnv: false, and handles SKIPPED checks in createProofRun", async () => {
    const dir = makeTempDir();
    const outFile = path.join(dir, "env.txt");
    process.env.PB_TEST_INHERITED = "from-parent";
    process.env.PB_TEST_UNSET = "should-be-cleared";
    try {
      const mergedProc = startManagedProcess(
        process.execPath,
        [
          "-e",
          "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ inherited: process.env.PB_TEST_INHERITED, added: process.env.PB_TEST_ADDED, cleared: process.env.PB_TEST_UNSET ?? null }));",
          outFile,
        ],
        {
          cwd: dir,
          env: { PB_TEST_ADDED: "from-child", PB_TEST_UNSET: undefined },
          logFile: path.join(dir, "merged.log"),
        }
      );
      await waitForLogPattern(path.join(dir, "merged.log"), /.*/).catch(() => undefined);
      const deadline = Date.now() + 3000;
      while (!mergedProc.exited && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const envData = JSON.parse(fs.readFileSync(outFile, "utf8")) as {
        inherited: string;
        added: string;
        cleared: string | null;
      };
      expect(envData).toEqual({ inherited: "from-parent", added: "from-child", cleared: null });

      const isolatedFile = path.join(dir, "isolated.txt");
      const isolatedProc = startManagedProcess(
        process.execPath,
        [
          "-e",
          "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ inherited: process.env.PB_TEST_INHERITED ?? null, only: process.env.PB_ONLY }));",
          isolatedFile,
        ],
        {
          cwd: dir,
          inheritEnv: false,
          env: { PB_ONLY: "yes" },
          logFile: path.join(dir, "isolated.log"),
        }
      );
      const deadline2 = Date.now() + 3000;
      while (!isolatedProc.exited && Date.now() < deadline2) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const isolatedData = JSON.parse(fs.readFileSync(isolatedFile, "utf8")) as {
        inherited: string | null;
        only: string;
      };
      expect(isolatedData).toEqual({ inherited: null, only: "yes" });

      const emptyEnvFile = path.join(dir, "empty-env.txt");
      const emptyEnvProc = startManagedProcess(
        process.execPath,
        [
          "-e",
          "require('node:fs').writeFileSync(process.argv[1], JSON.stringify(process.env));",
          emptyEnvFile,
        ],
        {
          cwd: dir,
          inheritEnv: false,
          logFile: path.join(dir, "empty-env.log"),
        }
      );
      const deadline3 = Date.now() + 3000;
      while (!emptyEnvProc.exited && Date.now() < deadline3) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const emptyEnvData = JSON.parse(fs.readFileSync(emptyEnvFile, "utf8")) as Record<string, string>;
      expect(emptyEnvData.PB_TEST_INHERITED).toBeUndefined();
      expect(emptyEnvData).toEqual({});
    } finally {
      delete process.env.PB_TEST_INHERITED;
      delete process.env.PB_TEST_UNSET;
    }

    const baseArtifacts = makeTempDir();
    const skippedOnlyRun = createProofRun(baseArtifacts, "demo", "skip-only");
    skippedOnlyRun.saveArtifact("ok.log", "log\n", "Log", "log");
    skippedOnlyRun.addCheck({
      id: "gated",
      name: "Gated check",
      kind: "runtime",
      status: "SKIPPED",
      details: "No local Docker daemon available",
    });
    const skipRes = skippedOnlyRun.finalize();
    expect(skipRes.bundle.overallStatus).toBe("FAIL");

    const visualRun = createProofRun(baseArtifacts, "demo", "visual-run");
    visualRun.saveArtifact("shots/fixed screen.png", "PNG", "Checkout screenshot", "screenshot");
    visualRun.addCheck({
      id: "checkout",
      name: "Checkout works",
      kind: "runtime",
      status: "PASS",
    });
    const visualRes = visualRun.finalize({
      doorsStatus: "HUMAN_REVIEW_REQUIRED",
      doorsReasons: ["supabase/migrations/001.sql — Database schema migrations"],
      flowDiagram: "flowchart LR\n  A[Start] --> B[Done]",
    });
    const diskJson = JSON.parse(fs.readFileSync(visualRes.proofJsonPath, "utf8")) as {
      doorsReasons?: string[];
      flowDiagram?: string;
    };
    expect(diskJson.doorsReasons).toEqual(["supabase/migrations/001.sql — Database schema migrations"]);
    expect(diskJson.flowDiagram).toBe("flowchart LR\n  A[Start] --> B[Done]");
    const diskMd = fs.readFileSync(visualRes.proofMdPath, "utf8");
    expect(diskMd).toContain("NEEDS YOUR REVIEW — Touches high-impact areas");
    expect(diskMd).toContain("![Checkout screenshot](shots/fixed%20screen.png)");
    expect(diskMd).toContain("```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```");
  });

  it("re-exports the runtime env guard", () => {
    expect(checkRuntimeEnv({ DATABASE_URL: "postgres://localhost/app" }).safe).toBe(true);
    expect(() => assertSafeRuntimeEnv({ STRIPE_SECRET_KEY: "sk_live_x" })).toThrow(/STRIPE_SECRET_KEY/);
  });

  it("parses --flow and --list-flows runtime arguments", () => {
    expect(parseRuntimeArgs([])).toEqual({ flows: [], listFlows: false });
    expect(parseRuntimeArgs(["--list-flows"])).toEqual({ flows: [], listFlows: true });
    expect(parseRuntimeArgs(["--flow", "checkout"])).toEqual({ flows: ["checkout"], listFlows: false });
    expect(parseRuntimeArgs(["--flow=checkout"])).toEqual({ flows: ["checkout"], listFlows: false });
    expect(parseRuntimeArgs(["--flow", "checkout, login"]).flows).toEqual(["checkout", "login"]);
    expect(parseRuntimeArgs(["--flow", "checkout", "--flow=login", "--flow", "checkout"]).flows).toEqual([
      "checkout",
      "login",
    ]);
    expect(parseRuntimeArgs(["--other", "x", "--flow", "a,"]).flows).toEqual(["a"]);

    expect(() => parseRuntimeArgs(["--flow"])).toThrow(/--flow requires a flow name/);
    expect(() => parseRuntimeArgs(["--flow", "--list-flows"])).toThrow(/--flow requires a flow name/);
    expect(() => parseRuntimeArgs(["--flow="])).toThrow(/--flow requires a flow name/);
    expect(() => parseRuntimeArgs(["--flow", " , "])).toThrow(/--list-flows/);

    const previousArgv = process.argv;
    process.argv = [previousArgv[0]!, "runtime.mjs", "--flow", "login"];
    try {
      expect(parseRuntimeArgs()).toEqual({ flows: ["login"], listFlows: false });
    } finally {
      process.argv = previousArgv;
    }
  });

  it("selects runtime flows by id, name, or slugified name in declared order", () => {
    const flows = [
      { id: "home", name: "Home page" },
      { id: "checkout", name: "Checkout Discount" },
      { id: "login" },
    ];

    expect(selectRuntimeFlows(flows, [])).toEqual({ selected: flows, filtered: false });
    expect(selectRuntimeFlows(flows, []).selected).not.toBe(flows);
    expect(selectRuntimeFlows(flows, ["LOGIN", "checkout"])).toEqual({
      selected: [flows[1], flows[2]],
      filtered: true,
    });
    expect(selectRuntimeFlows(flows, ["Checkout Discount"]).selected).toEqual([flows[1]]);
    expect(selectRuntimeFlows(flows, ["checkout-discount"]).selected).toEqual([flows[1]]);
    expect(selectRuntimeFlows(flows, ["home-page", "home"]).selected).toEqual([flows[0]]);
    expect(selectRuntimeFlows(flows, ["home", "checkout", "login"])).toEqual({ selected: flows, filtered: false });
    expect(() => selectRuntimeFlows(flows, ["check"])).toThrow(/Unknown runtime flow "check"/);
  });

  it("rejects unknown runtime flows with the list of available ids", () => {
    const flows = [{ id: "home" }, { id: "checkout", name: "Checkout" }];
    expect(() => selectRuntimeFlows(flows, ["checkout", "nope"])).toThrow(/Unknown runtime flow "nope".*home, checkout/s);
    expect(() => selectRuntimeFlows([], ["nope"])).toThrow(/no flows are configured/i);
  });

  it("records filteredFlows in the Proof Bundle only when non-empty", () => {
    const baseArtifacts = makeTempDir();
    const partialRun = createProofRun(baseArtifacts, "demo", "partial-run");
    partialRun.addCheck({ id: "checkout", name: "Checkout works", kind: "runtime", status: "PASS" });
    const partial = partialRun.finalize({ doorsStatus: "TWO_WAY_DOOR", filteredFlows: ["checkout"] });
    expect(partial.bundle.filteredFlows).toEqual(["checkout"]);
    const diskJson = JSON.parse(fs.readFileSync(partial.proofJsonPath, "utf8")) as { filteredFlows?: string[] };
    expect(diskJson.filteredFlows).toEqual(["checkout"]);
    const diskMd = fs.readFileSync(partial.proofMdPath, "utf8");
    expect(diskMd).toContain("PARTIAL RUN");
    expect(diskMd).not.toContain("SAFE TO MERGE");

    const fullRun = createProofRun(baseArtifacts, "demo", "full-run");
    fullRun.addCheck({ id: "checkout", name: "Checkout works", kind: "runtime", status: "PASS" });
    const full = fullRun.finalize({ doorsStatus: "TWO_WAY_DOOR", filteredFlows: [] });
    expect("filteredFlows" in full.bundle).toBe(false);
    expect(fs.readFileSync(full.proofMdPath, "utf8")).toContain("SAFE TO MERGE");
  });
});
