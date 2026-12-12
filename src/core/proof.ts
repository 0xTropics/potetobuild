import fs from "node:fs";
import path from "node:path";

export type CheckKind = "static" | "runtime" | "doors" | "mutation" | "grade";
export type CheckStatus = "PASS" | "FAIL" | "SKIPPED";
export type OverallProofStatus = "PASS" | "FAIL";

export interface ProofCheckResult {
  id: string;
  name: string;
  kind: CheckKind;
  status: CheckStatus;
  command?: string;
  redObserved?: string;
  greenObserved?: string;
  details?: string;
}

export interface ProofArtifact {
  label: string;
  path: string;
  kind: "screenshot" | "log" | "json" | "diff" | "report";
}

export interface ProofBundle {
  version: 1;
  runId: string;
  timestamp: string;
  repoName: string;
  overallStatus: OverallProofStatus;
  workTreeFingerprint?: string;
  doorsStatus?: "TWO_WAY_DOOR" | "HUMAN_REVIEW_REQUIRED";
  doorsReasons?: string[];
  flowDiagram?: string;
  filteredFlows?: string[];
  checks: ProofCheckResult[];
  artifacts: ProofArtifact[];
  summary?: string;
}

export interface HumanProofVerdict {
  headline: string;
  guidance: string;
}

/**
 * Return true iff `targetPath` resolves lexically inside `baseDir`.
 */
export function isSubpath(baseDir: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Validate a proof bundle and verify that every listed artifact exists inside `runDir` with size > 0.
 */
export function validateProofBundle(bundle: unknown, runDir: string): string[] {
  const errors: string[] = [];
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    return ["Proof bundle must be a JSON object."];
  }

  const b = bundle as Partial<ProofBundle>;
  if (b.version !== 1) errors.push(`Proof bundle version must be 1, got ${String(b.version)}.`);
  if (typeof b.runId !== "string" || b.runId.trim().length === 0) errors.push("Proof bundle missing 'runId'.");
  if (typeof b.timestamp !== "string" || b.timestamp.trim().length === 0) errors.push("Proof bundle missing 'timestamp'.");
  if (typeof b.repoName !== "string" || b.repoName.trim().length === 0) errors.push("Proof bundle missing 'repoName'.");
  if (b.overallStatus !== "PASS" && b.overallStatus !== "FAIL") {
    errors.push(`Proof bundle overallStatus must be PASS or FAIL, got ${String(b.overallStatus)}.`);
  }
  if (
    b.workTreeFingerprint !== undefined &&
    (typeof b.workTreeFingerprint !== "string" || b.workTreeFingerprint.trim().length === 0)
  ) {
    errors.push("Proof bundle 'workTreeFingerprint' must be a non-empty string when present.");
  }
  if (b.doorsStatus !== undefined && b.doorsStatus !== "TWO_WAY_DOOR" && b.doorsStatus !== "HUMAN_REVIEW_REQUIRED") {
    errors.push(`Proof bundle doorsStatus must be TWO_WAY_DOOR or HUMAN_REVIEW_REQUIRED, got ${String(b.doorsStatus)}.`);
  }
  if (b.doorsReasons !== undefined) {
    if (!Array.isArray(b.doorsReasons)) {
      errors.push("Proof bundle 'doorsReasons' must be an array of non-empty strings.");
    } else {
      for (let i = 0; i < b.doorsReasons.length; i++) {
        if (typeof b.doorsReasons[i] !== "string" || b.doorsReasons[i]!.trim().length === 0) {
          errors.push(`doorsReasons[${i}] must be a non-empty string.`);
        }
      }
    }
  }
  if (b.flowDiagram !== undefined) {
    if (typeof b.flowDiagram !== "string" || b.flowDiagram.trim().length === 0) {
      errors.push("Proof bundle 'flowDiagram' must be a non-empty string.");
    } else if (b.flowDiagram.includes("```")) {
      errors.push("Proof bundle 'flowDiagram' must not contain triple backticks.");
    }
  }
  if (b.filteredFlows !== undefined) {
    if (!Array.isArray(b.filteredFlows) || b.filteredFlows.length === 0) {
      errors.push("Proof bundle 'filteredFlows' must be a non-empty array of non-empty strings when present.");
    } else {
      for (let i = 0; i < b.filteredFlows.length; i++) {
        const flow: unknown = b.filteredFlows[i];
        if (typeof flow !== "string" || flow.trim().length === 0) {
          errors.push(`filteredFlows[${i}] must be a non-empty string.`);
        }
      }
    }
  }

  if (!Array.isArray(b.checks) || b.checks.length === 0) {
    errors.push("Proof bundle must contain a non-empty 'checks' array.");
  } else {
    for (let i = 0; i < b.checks.length; i++) {
      const c = b.checks[i];
      if (!c || typeof c !== "object") {
        errors.push(`checks[${i}] must be an object.`);
        continue;
      }
      if (typeof c.id !== "string" || !c.id) errors.push(`checks[${i}] missing 'id'.`);
      if (typeof c.name !== "string" || !c.name) errors.push(`checks[${i}] missing 'name'.`);
      if (c.status !== "PASS" && c.status !== "FAIL" && c.status !== "SKIPPED") {
        errors.push(`checks[${i}] invalid status '${String(c.status)}'.`);
      }
      if (c.status === "SKIPPED") {
        const reason = typeof c.details === "string" ? c.details.replace(/\s+/g, "") : "";
        if (reason.length < 5) {
          errors.push(
            `checks[${i}] ('${String(c.id ?? "")}') has status SKIPPED without a 'details' reason (at least 5 non-whitespace characters).`
          );
        }
      }
    }
    if (b.overallStatus === "PASS" && b.checks.some((c) => c?.status === "FAIL")) {
      errors.push("overallStatus cannot be PASS when one or more checks have status FAIL.");
    }
    if (b.overallStatus === "PASS" && !b.checks.some((c) => c?.status === "PASS")) {
      errors.push("overallStatus cannot be PASS without at least one passing check (all checks were skipped).");
    }
  }

  if (!Array.isArray(b.artifacts)) {
    errors.push("Proof bundle 'artifacts' must be an array.");
  } else {
    const absRunDir = path.resolve(runDir);
    const realRunDir = fs.existsSync(absRunDir) ? fs.realpathSync(absRunDir) : absRunDir;
    for (let i = 0; i < b.artifacts.length; i++) {
      const art = b.artifacts[i];
      if (!art || typeof art !== "object" || typeof art.path !== "string" || art.path.trim().length === 0) {
        errors.push(`artifacts[${i}] missing valid 'path'.`);
        continue;
      }
      const resolved = path.resolve(absRunDir, art.path);
      if (!isSubpath(absRunDir, resolved)) {
        errors.push(`artifacts[${i}] path '${art.path}' escapes runDir '${absRunDir}'.`);
        continue;
      }
      if (!fs.existsSync(resolved)) {
        errors.push(`artifacts[${i}] file does not exist: ${resolved}`);
        continue;
      }
      const realTarget = fs.realpathSync(resolved);
      if (!isSubpath(realRunDir, realTarget)) {
        errors.push(`artifacts[${i}] path '${art.path}' escapes runDir via symlink '${realTarget}'.`);
        continue;
      }
      const stat = fs.statSync(realTarget);
      if (!stat.isFile() || stat.size === 0) {
        errors.push(`artifacts[${i}] file is empty or not a regular file: ${resolved}`);
      }
    }
  }

  return errors;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

function sanitizeInlineMarkdown(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;").trim();
}

function sanitizeMarkdownAlt(text: string): string {
  const cleaned = text
    .replace(/[[\]\\]/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim();
  return cleaned || "Screenshot";
}

function encodeMarkdownAssetPath(relPath: string): string {
  return relPath
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) =>
      segment === "." || segment === ".."
        ? segment
        : encodeURIComponent(segment).replace(/\(/g, "%28").replace(/\)/g, "%29")
    )
    .join("/");
}

function describeFilteredFlows(flows: readonly string[]): string {
  return flows.map(sanitizeInlineMarkdown).join(", ");
}

/**
 * Derive a plain-English merge verdict and review guidance from a validated ProofBundle. A run filtered to
 * some flows (`filteredFlows`) is never reported as safe to merge.
 */
export function describeHumanVerdict(bundle: ProofBundle): HumanProofVerdict {
  if (bundle.overallStatus === "FAIL") {
    return {
      headline: "DO NOT MERGE — Verification failed",
      guidance: "One or more required checks failed. Review Checks and Visual Proof below before proceeding.",
    };
  }
  if (bundle.filteredFlows && bundle.filteredFlows.length > 0) {
    return {
      headline: `PARTIAL RUN — Filtered to: ${describeFilteredFlows(bundle.filteredFlows)}`,
      guidance: "Only the listed flows ran. Run full verify:runtime (without --flow) before pb-grade or PR.",
    };
  }
  if (bundle.doorsStatus === "HUMAN_REVIEW_REQUIRED") {
    return {
      headline: "NEEDS YOUR REVIEW — Touches high-impact areas",
      guidance:
        "Checks passed, but high-impact files or patterns were modified. Inspect the flagged door items and Visual Proof before approving.",
    };
  }
  const hasSkipped = bundle.checks.some((c) => c.status === "SKIPPED");
  if (hasSkipped) {
    return {
      headline:
        bundle.doorsStatus === "TWO_WAY_DOOR"
          ? "PASS WITH SKIPPED CHECKS — Reversible change"
          : "PASS WITH SKIPPED CHECKS — Verify skipped items",
      guidance: "Active checks passed, though environment-gated checks were skipped; confirm before release.",
    };
  }
  if (bundle.doorsStatus === "TWO_WAY_DOOR") {
    return {
      headline: "SAFE TO MERGE — Reversible change verified",
      guidance: "All checks passed and no high-impact one-way doors were touched.",
    };
  }
  return {
    headline: "CHECKS PASSED — Door status not checked",
    guidance: "All checks passed, though door classification was not recorded for this run.",
  };
}

/**
 * Render a concise PR-ready Markdown summary from a validated ProofBundle.
 */
export function renderProofMarkdown(bundle: ProofBundle): string {
  const skippedCount = bundle.checks.filter((c) => c.status === "SKIPPED").length;
  const verdict = describeHumanVerdict(bundle);
  const screenshots = bundle.artifacts.filter((a) => a.kind === "screenshot");
  const flow = typeof bundle.flowDiagram === "string" && bundle.flowDiagram.trim().length > 0
    ? bundle.flowDiagram.trim()
    : null;

  const lines: string[] = [
    `# Verification Proof Bundle (${bundle.overallStatus})`,
    "",
    `> **Verdict: ${verdict.headline}**`,
    `> ${verdict.guidance}`,
    "",
    `- **Repo:** ${sanitizeInlineMarkdown(bundle.repoName)}`,
    `- **Run ID:** ${sanitizeInlineMarkdown(bundle.runId)}`,
    `- **Timestamp:** ${sanitizeInlineMarkdown(bundle.timestamp)}`,
    ...(bundle.filteredFlows && bundle.filteredFlows.length > 0
      ? [`- **Filtered Flows:** ${describeFilteredFlows(bundle.filteredFlows)}`]
      : []),
    ...(bundle.doorsStatus ? [`- **Door Classification:** ${bundle.doorsStatus}`] : []),
  ];

  if (bundle.doorsReasons && bundle.doorsReasons.length > 0) {
    for (const reason of bundle.doorsReasons) {
      const sanitized = sanitizeInlineMarkdown(reason);
      if (sanitized.length > 0) {
        lines.push(`  - ${sanitized}`);
      }
    }
  }

  if (skippedCount > 0) {
    lines.push(
      `- **Skipped Checks:** ${skippedCount} of ${bundle.checks.length} (environment-gated; verify before release)`
    );
  }
  if (bundle.summary) {
    lines.push(`- **Summary:** ${sanitizeInlineMarkdown(bundle.summary)}`);
  }

  if (screenshots.length > 0 || flow !== null) {
    lines.push("", "## Visual Proof");
    for (const shot of screenshots) {
      const labelHeading = sanitizeInlineMarkdown(shot.label) || "Screenshot";
      lines.push("", `### ${labelHeading}`, "", `![${sanitizeMarkdownAlt(shot.label)}](${encodeMarkdownAssetPath(shot.path)})`);
    }
    if (flow !== null) {
      lines.push("", "### User Flow", "", "```mermaid", flow, "```");
    }
  }

  lines.push(
    "",
    "## Checks",
    "",
    "| ID | Name | Kind | Status | Evidence / Red -> Green |",
    "| --- | --- | --- | --- | --- |"
  );

  for (const check of bundle.checks) {
    const parts: string[] = [];
    if (check.redObserved) parts.push(`Red: ${check.redObserved}`);
    if (check.greenObserved) parts.push(`Green: ${check.greenObserved}`);
    if (check.details) parts.push(check.details);
    if (check.command) parts.push(`\`${check.command}\``);
    lines.push(
      `| ${escapeCell(check.id)} | ${escapeCell(check.name)} | ${check.kind} | ${check.status} | ${escapeCell(parts.join(" ; ") || "-")} |`
    );
  }

  lines.push("", "## Artifacts", "");
  if (bundle.artifacts.length === 0) {
    lines.push("- None");
  } else {
    for (const art of bundle.artifacts) {
      const safeLabel = sanitizeInlineMarkdown(art.label) || "Artifact";
      const safePath = art.path.replace(/[\r\n`]+/g, " ");
      lines.push(`- **${safeLabel}** (${art.kind}): \`${safePath}\``);
    }
  }
  lines.push("");

  return lines.join("\n");
}
