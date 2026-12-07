import fs from "node:fs";
import path from "node:path";
import { collectBoundaryFiles, parseBoundariesConfig } from "./boundaries.js";
import { findUnjustifiedSuppressions } from "./comments.js";
import { parseOneWayDoorsConfig } from "./doors.js";
import { parseAndValidateFeatureMap } from "./feature-map.js";
import { validateSkillMarkdown } from "./skills.js";

export interface RepoCheckResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  checked: string[];
}

const MAX_AGENTS_MD_LINES = 120;

/**
 * Validate that `rootDir` satisfies the potetobuild deterministic repository structure.
 */
export function checkRepoStructure(rootDir: string): RepoCheckResult {
  const absRoot = path.resolve(rootDir);
  const errors: string[] = [];
  const warnings: string[] = [];
  const checked: string[] = [];

  const agentsPath = path.join(absRoot, "AGENTS.md");
  checked.push("AGENTS.md");
  if (!fs.existsSync(agentsPath)) {
    errors.push("Missing AGENTS.md at repo root.");
  } else {
    const content = fs.readFileSync(agentsPath, "utf8");
    const normalized = content.replace(/\r?\n$/, "");
    const lineCount = normalized.length === 0 ? 0 : normalized.split(/\r?\n/).length;
    if (content.trim().length === 0) {
      errors.push("AGENTS.md must not be empty.");
    } else if (lineCount > MAX_AGENTS_MD_LINES) {
      errors.push(`AGENTS.md has ${lineCount} lines (max ${MAX_AGENTS_MD_LINES} lines to prevent context bloat).`);
    }
  }

  const featureMapPath = path.join(absRoot, ".verify", "feature-map.md");
  checked.push(".verify/feature-map.md");
  if (!fs.existsSync(featureMapPath)) {
    errors.push("Missing .verify/feature-map.md.");
  } else {
    const fmRes = parseAndValidateFeatureMap(fs.readFileSync(featureMapPath, "utf8"));
    if (!fmRes.valid) {
      errors.push(...fmRes.errors.map((e) => `.verify/feature-map.md: ${e}`));
    }
  }

  const doorsPath = path.join(absRoot, ".verify", "one-way-doors.yml");
  checked.push(".verify/one-way-doors.yml");
  if (!fs.existsSync(doorsPath)) {
    errors.push("Missing .verify/one-way-doors.yml.");
  } else {
    try {
      parseOneWayDoorsConfig(fs.readFileSync(doorsPath, "utf8"));
    } catch (err) {
      errors.push(`.verify/one-way-doors.yml: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const boundariesPath = path.join(absRoot, ".verify", "boundaries.json");
  if (fs.existsSync(boundariesPath)) {
    checked.push(".verify/boundaries.json");
    try {
      const boundariesConfig = parseBoundariesConfig(fs.readFileSync(boundariesPath, "utf8"));
      const boundaryFiles = collectBoundaryFiles(absRoot, boundariesConfig);
      for (const relFile of boundaryFiles) {
        if (!/\.[cm]?[jt]sx?$/i.test(relFile)) continue;
        const content = fs.readFileSync(path.join(absRoot, relFile), "utf8");
        const violations = findUnjustifiedSuppressions(content, relFile, { selfSuppressingOnly: true });
        for (const v of violations) {
          errors.push(`${relFile}:${v.line}:${v.column}: ${v.message}`);
        }
      }
    } catch (err) {
      errors.push(`.verify/boundaries.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const skillsDir = path.join(absRoot, "skills");
  if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillMd = path.join(skillsDir, entry.name, "SKILL.md");
      if (!fs.existsSync(skillMd)) continue;
      checked.push(`skills/${entry.name}/SKILL.md`);
      errors.push(...validateSkillMarkdown(`skills/${entry.name}/SKILL.md`, fs.readFileSync(skillMd, "utf8")));
    }
  }

  const pkgPath = path.join(absRoot, "package.json");
  if (fs.existsSync(pkgPath)) {
    checked.push("package.json");
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      if (!scripts["verify:static"]) {
        errors.push("package.json is missing required script 'verify:static'.");
      }
      if (!scripts["verify:runtime"]) {
        errors.push("package.json is missing required script 'verify:runtime'.");
      }
    } catch (err) {
      errors.push(`package.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    checked,
  };
}
