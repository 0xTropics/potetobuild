import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type ProofBundle, renderProofMarkdown, validateProofBundle } from "../src/core/proof.js";

const tempDirs: string[] = [];

function makeTempRunDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-proof-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("proof bundle validation and rendering", () => {
  it("rejects missing files, empty files, path traversal, symlinks escaping runDir, and PASS with FAIL checks", () => {
    const runDir = makeTempRunDir();
    const outsideDir = makeTempRunDir();
    const outsideSecret = path.join(outsideDir, "secret.txt");
    fs.writeFileSync(outsideSecret, "SECRET");
    fs.writeFileSync(path.join(runDir, "empty.png"), "");
    fs.symlinkSync(outsideSecret, path.join(runDir, "escaped-link.png"));

    const bundle: ProofBundle = {
      version: 1,
      runId: "run-1",
      timestamp: "2026-12-06T12:00:00Z",
      repoName: "demo",
      overallStatus: "PASS",
      doorsStatus: "TWO_WAY_DOOR",
      checks: [{ id: "c1", name: "Checkout proof", kind: "runtime", status: "FAIL" }],
      artifacts: [
        { label: "Missing screenshot", path: "missing.png", kind: "screenshot" },
        { label: "Empty screenshot", path: "empty.png", kind: "screenshot" },
        { label: "Traversal path", path: "../outside.png", kind: "screenshot" },
        { label: "Escaped symlink", path: "escaped-link.png", kind: "screenshot" },
      ],
    };

    const errors = validateProofBundle(bundle, runDir);
    expect(errors.some((e) => e.includes("overallStatus cannot be PASS"))).toBe(true);
    expect(errors.some((e) => e.includes("does not exist"))).toBe(true);
    expect(errors.some((e) => e.includes("empty"))).toBe(true);
    expect(errors.some((e) => e.includes("escapes runDir"))).toBe(true);
    expect(errors.some((e) => e.includes("via symlink"))).toBe(true);
  });

  it("allows legitimate dot-prefixed filenames inside runDir and renders markdown", () => {
    const runDir = makeTempRunDir();
    fs.writeFileSync(path.join(runDir, "..proof.png"), "PNGDATA");

    const bundle: ProofBundle = {
      version: 1,
      runId: "run-2",
      timestamp: "2026-12-06T12:00:00Z",
      repoName: "demo",
      overallStatus: "PASS",
      doorsStatus: "TWO_WAY_DOOR",
      checks: [
        {
          id: "browser-checkout",
          name: "Checkout discount",
          kind: "runtime",
          status: "PASS",
          redObserved: "Total stayed $54.98",
          greenObserved: "Total updated to $44.98",
        },
      ],
      artifacts: [{ label: "Fixed screenshot", path: "..proof.png", kind: "screenshot" }],
    };

    expect(validateProofBundle(bundle, runDir)).toEqual([]);
    const md = renderProofMarkdown(bundle);
    expect(md).toContain("Checkout discount");
    expect(md).toContain("TWO_WAY_DOOR");
    expect(md).toContain("..proof.png");

    const skippedWithoutReason: ProofBundle = {
      ...bundle,
      checks: [
        bundle.checks[0]!,
        { id: "db-suite", name: "Local Postgres suite", kind: "runtime", status: "SKIPPED" },
      ],
    };
    expect(validateProofBundle(skippedWithoutReason, runDir).some((e) => /SKIPPED/i.test(e))).toBe(true);

    const allSkippedPass: ProofBundle = {
      ...bundle,
      overallStatus: "PASS",
      checks: [
        {
          id: "db-suite",
          name: "Local Postgres suite",
          kind: "runtime",
          status: "SKIPPED",
          details: "Docker WSL integration disabled locally",
        },
      ],
    };
    expect(validateProofBundle(allSkippedPass, runDir).some((e) => /all checks were skipped/i.test(e))).toBe(true);

    const partialSkipped: ProofBundle = {
      ...bundle,
      checks: [
        bundle.checks[0]!,
        {
          id: "db-suite",
          name: "Local Postgres suite",
          kind: "runtime",
          status: "SKIPPED",
          details: "Docker WSL integration disabled locally",
        },
      ],
    };
    expect(validateProofBundle(partialSkipped, runDir)).toEqual([]);
    const skippedMd = renderProofMarkdown(partialSkipped);
    expect(skippedMd).toContain("Skipped Checks:** 1 of 2");
    expect(skippedMd).toContain("Docker WSL integration disabled locally");
  });
});
