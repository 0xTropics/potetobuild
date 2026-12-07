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
  doorsStatus?: "TWO_WAY_DOOR" | "HUMAN_REVIEW_REQUIRED";
  checks: ProofCheckResult[];
  artifacts: ProofArtifact[];
  summary?: string;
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
          errors.push(`checks[${i}] ('${String(c.id ?? "")}') has status SKIPPED without a non-empty 'details' reason.`);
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
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * Render a concise PR-ready Markdown summary from a validated ProofBundle.
 */
export function renderProofMarkdown(bundle: ProofBundle): string {
  const skippedCount = bundle.checks.filter((c) => c.status === "SKIPPED").length;
  const lines: string[] = [
    `# Verification Proof Bundle (${bundle.overallStatus})`,
    "",
    `- **Repo:** ${bundle.repoName}`,
    `- **Run ID:** ${bundle.runId}`,
    `- **Timestamp:** ${bundle.timestamp}`,
    ...(bundle.doorsStatus ? [`- **Door Classification:** ${bundle.doorsStatus}`] : []),
    ...(skippedCount > 0
      ? [`- **Skipped Checks:** ${skippedCount} of ${bundle.checks.length} (environment-gated; verify before release)`]
      : []),
    ...(bundle.summary ? [`- **Summary:** ${bundle.summary}`] : []),
    "",
    "## Checks",
    "",
    "| ID | Name | Kind | Status | Evidence / Red -> Green |",
    "| --- | --- | --- | --- | --- |",
  ];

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
      lines.push(`- **${art.label}** (${art.kind}): \`${art.path}\``);
    }
  }
  lines.push("");

  return lines.join("\n");
}
