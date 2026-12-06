import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

export type SkillTargetName = "claude" | "antigravity" | "cursor" | "all";

export interface SkillTargetDir {
  target: Exclude<SkillTargetName, "all">;
  dir: string;
}

export interface InstallSkillsOptions {
  sourceSkillsDir: string;
  homeDir: string;
  target: SkillTargetName;
  dryRun?: boolean;
  uninstall?: boolean;
}

export interface SkillInstallAction {
  skill: string;
  target: Exclude<SkillTargetName, "all">;
  destPath: string;
  status: "linked" | "unchanged" | "removed" | "would-link" | "would-remove" | "skipped";
}

export interface InstallSkillsResult {
  skills: string[];
  actions: SkillInstallAction[];
}

const KEBAB_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Validate an opt-in `SKILL.md` file: requires kebab name, description, `disable-model-invocation: true`, and zero hooks.
 */
export function validateSkillMarkdown(filePath: string, content: string): string[] {
  const errors: string[] = [];
  const normalized = content.replace(/\r\n/g, "\n");

  if (!normalized.startsWith("---\n")) {
    return [`${filePath}: SKILL.md must start with YAML frontmatter ('---').`];
  }

  const endMarker = normalized.indexOf("\n---\n", 4);
  const endMarkerEof = endMarker === -1 && normalized.endsWith("\n---") ? normalized.length - 4 : -1;
  const splitIdx = endMarker !== -1 ? endMarker : endMarkerEof;
  if (splitIdx === -1) {
    return [`${filePath}: SKILL.md frontmatter is missing closing '---'.`];
  }

  const frontmatterRaw = normalized.slice(4, splitIdx);
  const body = normalized.slice(splitIdx + (endMarker !== -1 ? 5 : 4)).trim();

  let parsed: unknown;
  try {
    parsed = YAML.parse(frontmatterRaw);
  } catch (err) {
    return [`${filePath}: invalid YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`];
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [`${filePath}: frontmatter must be a YAML object.`];
  }

  const fm = parsed as Record<string, unknown>;
  if (typeof fm.name !== "string" || !KEBAB_NAME_RE.test(fm.name)) {
    errors.push(`${filePath}: frontmatter 'name' must be a non-empty kebab-case string.`);
  }
  if (typeof fm.description !== "string" || fm.description.trim().length === 0) {
    errors.push(`${filePath}: frontmatter 'description' must be a non-empty string.`);
  }
  if (fm["disable-model-invocation"] !== true) {
    errors.push(`${filePath}: frontmatter must set 'disable-model-invocation: true' so skills remain strictly opt-in.`);
  }
  if ("hooks" in fm && fm.hooks !== undefined) {
    errors.push(`${filePath}: frontmatter must not define 'hooks' (always-on hooks are forbidden).`);
  }
  if (body.length === 0) {
    errors.push(`${filePath}: SKILL.md markdown body must not be empty.`);
  }

  return errors;
}

/**
 * Resolve destination skill directories inside `homeDir` for supported T3 Code harnesses.
 */
export function resolveSkillTargets(homeDir: string, target: SkillTargetName): SkillTargetDir[] {
  const allTargets: SkillTargetDir[] = [
    { target: "claude", dir: path.join(homeDir, ".claude", "skills") },
    { target: "antigravity", dir: path.join(homeDir, ".gemini", "config", "skills") },
    { target: "cursor", dir: path.join(homeDir, ".cursor", "skills") },
  ];
  if (target === "all") return allTargets;
  return allTargets.filter((t) => t.target === target);
}

function listValidSkillDirs(sourceSkillsDir: string): string[] {
  const absSource = path.resolve(sourceSkillsDir);
  if (!fs.existsSync(absSource)) {
    throw new Error(`Skills source directory does not exist: ${absSource}`);
  }
  const entries = fs.readdirSync(absSource, { withFileTypes: true });
  const skills: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillMd = path.join(absSource, entry.name, "SKILL.md");
    if (!fs.existsSync(skillMd)) continue;
    const errors = validateSkillMarkdown(skillMd, fs.readFileSync(skillMd, "utf8"));
    if (errors.length > 0) {
      throw new Error(`Invalid skill '${entry.name}':\n${errors.join("\n")}`);
    }
    skills.push(entry.name);
  }

  if (skills.length === 0) {
    throw new Error(`No valid skills found under ${absSource}`);
  }

  skills.sort();
  return skills;
}

/**
 * Symlink (or uninstall symlinks for) potetobuild opt-in skills into target harness directories.
 */
export function installSkills(options: InstallSkillsOptions): InstallSkillsResult {
  const absSource = path.resolve(options.sourceSkillsDir);
  const skills = listValidSkillDirs(absSource);
  const targets = resolveSkillTargets(options.homeDir, options.target);
  const actions: SkillInstallAction[] = [];

  for (const { target, dir: targetDir } of targets) {
    if (!options.uninstall && !options.dryRun) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    for (const skill of skills) {
      const srcSkillPath = path.join(absSource, skill);
      const destPath = path.join(targetDir, skill);

      let existsStat: fs.Stats | null = null;
      try {
        existsStat = fs.lstatSync(destPath);
      } catch {
        existsStat = null;
      }

      if (options.uninstall) {
        if (!existsStat || !existsStat.isSymbolicLink()) {
          actions.push({ skill, target, destPath, status: "skipped" });
          continue;
        }
        const rawTarget = fs.readlinkSync(destPath);
        const resolvedLink = path.resolve(path.dirname(destPath), rawTarget);
        if (resolvedLink !== srcSkillPath) {
          actions.push({ skill, target, destPath, status: "skipped" });
          continue;
        }
        if (options.dryRun) {
          actions.push({ skill, target, destPath, status: "would-remove" });
        } else {
          fs.unlinkSync(destPath);
          actions.push({ skill, target, destPath, status: "removed" });
        }
        continue;
      }

      if (existsStat) {
        if (!existsStat.isSymbolicLink()) {
          throw new Error(
            `Refusing to overwrite non-symlink path at ${destPath}. Remove or rename it manually first.`
          );
        }
        const rawTarget = fs.readlinkSync(destPath);
        const resolvedLink = path.resolve(path.dirname(destPath), rawTarget);
        if (resolvedLink === srcSkillPath) {
          actions.push({ skill, target, destPath, status: "unchanged" });
          continue;
        }
        throw new Error(
          `Existing symlink at ${destPath} points to ${resolvedLink} instead of ${srcSkillPath}.`
        );
      }

      if (options.dryRun) {
        actions.push({ skill, target, destPath, status: "would-link" });
      } else {
        fs.symlinkSync(srcSkillPath, destPath, "dir");
        actions.push({ skill, target, destPath, status: "linked" });
      }
    }
  }

  return { skills, actions };
}
