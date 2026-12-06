import picomatch from "picomatch";
import YAML from "yaml";

export interface OneWayDoorRule {
  id: string;
  description: string;
  paths: string[];
  contentPatterns?: string[];
  action: "require_human_review";
}

export interface OneWayDoorsConfig {
  version: 1;
  rules: OneWayDoorRule[];
}

export interface DoorMatch {
  ruleId: string;
  description: string;
  file: string;
  action: "require_human_review";
  matchedBy: "path" | "content" | "unverified-content";
  matchedPattern?: string;
}

export type DiffInput = string | { kind: "diff" | "raw"; content: string };

export interface DoorEvaluationResult {
  classification: "TWO_WAY_DOOR" | "HUMAN_REVIEW_REQUIRED";
  matches: DoorMatch[];
  checkedFiles: number;
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function extractChangedDiffLines(diffText: string): string[] {
  const lines = diffText.split(/\r?\n/);
  const hasHunkHeaders = lines.some((line) => line.startsWith("@@ "));

  if (hasHunkHeaders) {
    const changed: string[] = [];
    let inHunk = false;
    for (const line of lines) {
      if (line.startsWith("diff --git ")) {
        inHunk = false;
        continue;
      }
      if (line.startsWith("@@ ")) {
        inHunk = true;
        continue;
      }
      if (!inHunk) {
        continue;
      }
      if (line.startsWith("+") || line.startsWith("-")) {
        changed.push(line.slice(1));
      }
    }
    return changed;
  }

  const hasGitFileHeaders = lines.some((line) => /^(?:---|\+\+\+) (?:[ab]\/|\/dev\/null)/.test(line));
  if (hasGitFileHeaders) {
    const changed: string[] = [];
    for (const line of lines) {
      if (/^(?:---|\+\+\+) (?:[ab]\/|\/dev\/null)/.test(line)) continue;
      if (line.startsWith("+") || line.startsWith("-")) {
        changed.push(line.slice(1));
      }
    }
    return changed;
  }

  return lines;
}

/**
 * Parse and validate a `.verify/one-way-doors.yml` configuration.
 */
export function parseOneWayDoorsConfig(yamlText: string): OneWayDoorsConfig {
  let raw: unknown;
  try {
    raw = YAML.parse(yamlText);
  } catch (err) {
    throw new Error(`Invalid YAML in one-way-doors config: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("one-way-doors config must be a YAML mapping object.");
  }

  const record = raw as Record<string, unknown>;
  if (record.version !== 1) {
    throw new Error(`one-way-doors config version must be 1, got ${String(record.version)}.`);
  }

  if (!Array.isArray(record.rules) || record.rules.length === 0) {
    throw new Error("one-way-doors config must contain a non-empty 'rules' array.");
  }

  const parsedRules: OneWayDoorRule[] = record.rules.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`one-way-doors rule[${idx}] must be an object.`);
    }
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || r.id.trim().length === 0) {
      throw new Error(`one-way-doors rule[${idx}] is missing a non-empty 'id'.`);
    }
    if (typeof r.description !== "string" || r.description.trim().length === 0) {
      throw new Error(`one-way-doors rule '${r.id}' is missing a non-empty 'description'.`);
    }
    if (!Array.isArray(r.paths) || r.paths.length === 0 || r.paths.some((p) => typeof p !== "string" || p.trim().length === 0)) {
      throw new Error(`one-way-doors rule '${r.id}' must define a non-empty string array 'paths'.`);
    }
    if (r.action !== "require_human_review") {
      throw new Error(`one-way-doors rule '${r.id}' action must be 'require_human_review'.`);
    }

    let contentPatterns: string[] | undefined;
    if (r.contentPatterns !== undefined) {
      if (
        !Array.isArray(r.contentPatterns) ||
        r.contentPatterns.length === 0 ||
        r.contentPatterns.some((p) => typeof p !== "string" || p.length === 0)
      ) {
        throw new Error(`one-way-doors rule '${r.id}' contentPatterns must be a non-empty string array.`);
      }
      for (const pat of r.contentPatterns as string[]) {
        try {
          new RegExp(pat, "i");
        } catch (err) {
          throw new Error(
            `one-way-doors rule '${r.id}' has invalid regex '${pat}': ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
      contentPatterns = [...(r.contentPatterns as string[])];
    }

    return {
      id: r.id.trim(),
      description: r.description.trim(),
      paths: (r.paths as string[]).map((p) => p.trim()),
      ...(contentPatterns ? { contentPatterns } : {}),
      action: "require_human_review",
    };
  });

  return {
    version: 1,
    rules: parsedRules,
  };
}

/**
 * Evaluate changed files (and optional per-file diffs) against one-way-door rules.
 */
export function evaluateOneWayDoors(
  config: OneWayDoorsConfig,
  changedFiles: string[],
  diffByFile?: Record<string, DiffInput>
): DoorEvaluationResult {
  const matches: DoorMatch[] = [];
  const seen = new Set<string>();

  const compiledRules = config.rules.map((rule) => ({
    rule,
    pathMatchers: rule.paths.map((glob) => picomatch(glob, { dot: true })),
    contentRegexes: (rule.contentPatterns ?? []).map((pat) => ({
      pattern: pat,
      regex: new RegExp(pat, "i"),
    })),
  }));

  for (const rawFile of changedFiles) {
    const file = normalizePath(rawFile);
    if (!file) continue;

    for (const { rule, pathMatchers, contentRegexes } of compiledRules) {
      const pathMatched = pathMatchers.some((isMatch) => isMatch(file));
      if (!pathMatched) continue;

      const dedupKey = `${rule.id}::${file}`;
      if (seen.has(dedupKey)) continue;

      if (contentRegexes.length === 0) {
        seen.add(dedupKey);
        matches.push({
          ruleId: rule.id,
          description: rule.description,
          file,
          action: rule.action,
          matchedBy: "path",
        });
        continue;
      }

      const diffEntry = diffByFile?.[file] ?? diffByFile?.[rawFile];
      if (diffEntry === undefined) {
        seen.add(dedupKey);
        matches.push({
          ruleId: rule.id,
          description: `${rule.description} (content unavailable for pattern inspection)`,
          file,
          action: rule.action,
          matchedBy: "unverified-content",
        });
        continue;
      }

      const changedLines =
        typeof diffEntry === "string"
          ? extractChangedDiffLines(diffEntry)
          : diffEntry.kind === "raw"
            ? diffEntry.content.split(/\r?\n/)
            : extractChangedDiffLines(diffEntry.content);
      const hit = contentRegexes.find(({ regex }) => changedLines.some((line) => regex.test(line)));
      if (hit) {
        seen.add(dedupKey);
        matches.push({
          ruleId: rule.id,
          description: rule.description,
          file,
          action: rule.action,
          matchedBy: "content",
          matchedPattern: hit.pattern,
        });
      }
    }
  }

  return {
    classification: matches.length > 0 ? "HUMAN_REVIEW_REQUIRED" : "TWO_WAY_DOOR",
    matches,
    checkedFiles: changedFiles.filter((f) => normalizePath(f).length > 0).length,
  };
}
