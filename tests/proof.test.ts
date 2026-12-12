import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  describeHumanVerdict,
  type ProofBundle,
  renderProofMarkdown,
  validateProofBundle,
} from "../src/core/proof.js";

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
    expect(validateProofBundle({ ...bundle, workTreeFingerprint: "a".repeat(64) }, runDir)).toEqual([]);
    expect(
      validateProofBundle({ ...bundle, workTreeFingerprint: "" }, runDir).some((e) => e.includes("workTreeFingerprint"))
    ).toBe(true);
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

  it("renders human-first verdicts, doorsReasons, inline screenshots, Mermaid flows, and validates new fields", () => {
    const runDir = makeTempRunDir();
    fs.mkdirSync(path.join(runDir, "shots"), { recursive: true });
    fs.writeFileSync(path.join(runDir, "shots", "checkout fixed.png"), "PNGDATA");
    fs.writeFileSync(path.join(runDir, "run.log"), "ok\n");

    const baseBundle: ProofBundle = {
      version: 1,
      runId: "run-visual",
      timestamp: "2026-12-07T12:00:00Z",
      repoName: "shop",
      overallStatus: "PASS",
      doorsStatus: "TWO_WAY_DOOR",
      checks: [{ id: "ui", name: "Checkout flow", kind: "runtime", status: "PASS" }],
      artifacts: [{ label: "Runtime log", path: "run.log", kind: "log" }],
    };

    expect(describeHumanVerdict(baseBundle).headline).toBe("SAFE TO MERGE — Reversible change verified");
    const noVisualMd = renderProofMarkdown(baseBundle);
    expect(noVisualMd).toContain("> **Verdict: SAFE TO MERGE — Reversible change verified**");
    expect(noVisualMd).not.toContain("## Visual Proof");

    const reviewBundle: ProofBundle = {
      ...baseBundle,
      doorsStatus: "HUMAN_REVIEW_REQUIRED",
      doorsReasons: ["supabase/migrations/001.sql — Database schema migrations"],
      artifacts: [
        ...baseBundle.artifacts,
        { label: "Checkout [Fixed]", path: "shots/checkout fixed.png", kind: "screenshot" },
      ],
      flowDiagram: "flowchart LR\n  Cart --> Checkout",
    };
    expect(validateProofBundle(reviewBundle, runDir)).toEqual([]);
    expect(describeHumanVerdict(reviewBundle).headline).toBe("NEEDS YOUR REVIEW — Touches high-impact areas");

    const reviewMd = renderProofMarkdown(reviewBundle);
    expect(reviewMd).toContain("> **Verdict: NEEDS YOUR REVIEW — Touches high-impact areas**");
    expect(reviewMd).toContain("  - supabase/migrations/001.sql — Database schema migrations");
    expect(reviewMd).toContain("## Visual Proof");
    expect(reviewMd.indexOf("## Visual Proof")).toBeLessThan(reviewMd.indexOf("## Checks"));
    expect(reviewMd).toContain("![Checkout Fixed](shots/checkout%20fixed.png)");
    expect(reviewMd).toContain("### User Flow\n\n```mermaid\nflowchart LR\n  Cart --> Checkout\n```");
    expect(reviewMd).toContain("`shots/checkout fixed.png`");

    expect(describeHumanVerdict({ ...baseBundle, overallStatus: "FAIL" }).headline).toBe(
      "DO NOT MERGE — Verification failed"
    );
    expect(
      describeHumanVerdict({
        ...baseBundle,
        checks: [
          baseBundle.checks[0]!,
          { id: "opt", name: "Optional suite", kind: "runtime", status: "SKIPPED", details: "No Docker daemon" },
        ],
      }).headline
    ).toBe("PASS WITH SKIPPED CHECKS — Reversible change");
    expect(describeHumanVerdict({ ...baseBundle, doorsStatus: undefined }).headline).toBe(
      "CHECKS PASSED — Door status not checked"
    );

    expect(validateProofBundle({ ...baseBundle, doorsStatus: "INVALID" }, runDir).length).toBeGreaterThan(0);
    expect(validateProofBundle({ ...baseBundle, doorsReasons: "not-array" }, runDir).length).toBeGreaterThan(0);
    expect(validateProofBundle({ ...baseBundle, doorsReasons: ["  "] }, runDir).length).toBeGreaterThan(0);
    expect(validateProofBundle({ ...baseBundle, flowDiagram: "   " }, runDir).length).toBeGreaterThan(0);
    expect(
      validateProofBundle({ ...baseBundle, flowDiagram: "flowchart LR\n```" }, runDir).length
    ).toBeGreaterThan(0);

    fs.writeFileSync(path.join(runDir, "shots", "a).png"), "PNGDATA");
    fs.writeFileSync(path.join(runDir, "shots", "(view).png"), "PNGDATA");
    const hardenedBundle: ProofBundle = {
      ...baseBundle,
      doorsStatus: "HUMAN_REVIEW_REQUIRED",
      doorsReasons: [
        "evil\n## Injected heading\n<img src=x onerror=alert(1)>",
        "evil\r## SAFE TO MERGE",
      ],
      summary: "Summary <script>bad</script>\r\r# Next",
      checks: [{ id: "ui", name: "Checkout flow", kind: "runtime", status: "PASS", details: "line1\rline2" }],
      artifacts: [
        { label: "trail\\", path: "shots/a).png", kind: "screenshot" },
        { label: "<script>x</script>\r\r# Label heading", path: "shots/(view).png", kind: "screenshot" },
      ],
    };
    expect(validateProofBundle(hardenedBundle, runDir)).toEqual([]);
    const hardenedMd = renderProofMarkdown(hardenedBundle);
    expect(hardenedMd).not.toContain("\r");
    expect(hardenedMd).not.toContain("\n## Injected heading");
    expect(hardenedMd).toContain("  - evil ## Injected heading &lt;img src=x onerror=alert(1)&gt;");
    expect(hardenedMd).toContain("  - evil ## SAFE TO MERGE");
    expect(hardenedMd).toContain("- **Summary:** Summary &lt;script&gt;bad&lt;/script&gt; # Next");
    expect(hardenedMd).toContain("line1 line2");
    expect(hardenedMd).toContain("![trail](shots/a%29.png)");
    expect(hardenedMd).toContain("### &lt;script&gt;x&lt;/script&gt; # Label heading");
    expect(hardenedMd).toContain("![&lt;script&gt;x&lt;/script&gt; # Label heading](shots/%28view%29.png)");
  });

  it("validates filteredFlows and never reports a filtered run as safe to merge", () => {
    const runDir = makeTempRunDir();
    const baseBundle: ProofBundle = {
      version: 1,
      runId: "run-partial",
      timestamp: "2026-12-11T12:00:00Z",
      repoName: "shop",
      overallStatus: "PASS",
      doorsStatus: "TWO_WAY_DOOR",
      checks: [{ id: "checkout", name: "Checkout flow", kind: "runtime", status: "PASS" }],
      artifacts: [],
    };

    expect(validateProofBundle({ ...baseBundle, filteredFlows: ["checkout"] }, runDir)).toEqual([]);
    expect(validateProofBundle({ ...baseBundle, filteredFlows: [] }, runDir).length).toBeGreaterThan(0);
    expect(validateProofBundle({ ...baseBundle, filteredFlows: ["  "] }, runDir).length).toBeGreaterThan(0);
    expect(validateProofBundle({ ...baseBundle, filteredFlows: [42] }, runDir).length).toBeGreaterThan(0);
    expect(validateProofBundle({ ...baseBundle, filteredFlows: "checkout" }, runDir).length).toBeGreaterThan(0);

    const partial = describeHumanVerdict({ ...baseBundle, filteredFlows: ["checkout", "login"] });
    expect(partial.headline).toMatch(/^PARTIAL RUN — Filtered to: checkout, login/);
    expect(partial.headline).not.toMatch(/SAFE TO MERGE|CHECKS PASSED/);
    expect(`${partial.headline} ${partial.guidance}`).toMatch(/full verify:runtime/);
    expect(`${partial.headline} ${partial.guidance}`).toMatch(/pb-grade/);

    for (const variant of [
      { doorsStatus: undefined },
      { doorsStatus: "HUMAN_REVIEW_REQUIRED" as const },
      {
        checks: [
          baseBundle.checks[0]!,
          { id: "opt", name: "Optional", kind: "runtime" as const, status: "SKIPPED" as const, details: "No Docker daemon" },
        ],
      },
    ]) {
      const headline = describeHumanVerdict({ ...baseBundle, ...variant, filteredFlows: ["checkout"] }).headline;
      expect(headline).toMatch(/^PARTIAL RUN/);
    }
    expect(describeHumanVerdict({ ...baseBundle, overallStatus: "FAIL", filteredFlows: ["checkout"] }).headline).toBe(
      "DO NOT MERGE — Verification failed"
    );

    const md = renderProofMarkdown({ ...baseBundle, filteredFlows: ["checkout", "evil\n## Injected <b>x</b>"] });
    expect(md).not.toContain("SAFE TO MERGE");
    expect(md).toContain("> **Verdict: PARTIAL RUN — Filtered to: checkout, evil ## Injected &lt;b&gt;x&lt;/b&gt;");
    expect(md).toContain("- **Filtered Flows:** checkout, evil ## Injected &lt;b&gt;x&lt;/b&gt;");
    expect(md).not.toContain("\n## Injected");
    expect(renderProofMarkdown(baseBundle)).not.toContain("Filtered Flows");
  });
});
