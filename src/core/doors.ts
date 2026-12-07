import YAML from "yaml";
import { compileGlobMatcher } from "./glob.js";

export interface OneWayDoorRule {
  id: string;
  description: string;
  paths: string[];
  contentPatterns?: string[];
  caseSensitive?: boolean;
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

interface DiffSideHunk {
  text: string;
  changedSpans: Array<[number, number]>;
}

interface ParsedDiffContent {
  kind: "hunks";
  sides: DiffSideHunk[];
}

interface ParsedRawContent {
  kind: "raw";
  content: string;
}

type PreparedDiff = ParsedDiffContent | ParsedRawContent;

function buildHunkSides(hunkLines: string[]): DiffSideHunk[] {
  let newText = "";
  let oldText = "";
  const newChangedSpans: Array<[number, number]> = [];
  const oldChangedSpans: Array<[number, number]> = [];

  for (const line of hunkLines) {
    if (line.startsWith("\\ ")) {
      continue;
    }
    if (line.startsWith("+")) {
      const text = line.slice(1);
      const start = newText.length;
      newText += text;
      const end = newText.length;
      newChangedSpans.push([start, end > start ? end : start + 1]);
      newText += "\n";
    } else if (line.startsWith("-")) {
      const text = line.slice(1);
      const start = oldText.length;
      oldText += text;
      const end = oldText.length;
      oldChangedSpans.push([start, end > start ? end : start + 1]);
      oldText += "\n";
    } else {
      const text = line.startsWith(" ") ? line.slice(1) : line;
      newText += `${text}\n`;
      oldText += `${text}\n`;
    }
  }

  const sides: DiffSideHunk[] = [];
  if (newChangedSpans.length > 0) {
    sides.push({ text: newText, changedSpans: newChangedSpans });
  }
  if (oldChangedSpans.length > 0) {
    sides.push({ text: oldText, changedSpans: oldChangedSpans });
  }
  return sides;
}

function prepareDiffContent(diffEntry: DiffInput): PreparedDiff {
  if (typeof diffEntry !== "string" && diffEntry.kind === "raw") {
    return { kind: "raw", content: diffEntry.content };
  }

  const diffText = typeof diffEntry === "string" ? diffEntry : diffEntry.content;
  const lines = diffText.split(/\r?\n/);
  const hasHunkHeaders = lines.some((line) => line.startsWith("@@ "));

  if (hasHunkHeaders) {
    const sides: DiffSideHunk[] = [];
    let currentHunk: string[] = [];
    let inHunk = false;

    const flushHunk = (): void => {
      if (currentHunk.length > 0) {
        sides.push(...buildHunkSides(currentHunk));
        currentHunk = [];
      }
    };

    for (const line of lines) {
      if (line.startsWith("diff --git ")) {
        flushHunk();
        inHunk = false;
        continue;
      }
      if (line.startsWith("@@ ")) {
        flushHunk();
        inHunk = true;
        continue;
      }
      if (!inHunk) {
        continue;
      }
      currentHunk.push(line);
    }
    flushHunk();
    return { kind: "hunks", sides };
  }

  const hasGitFileHeaders = lines.some((line) => /^(?:---|\+\+\+) (?:[ab]\/|\/dev\/null)/.test(line));
  if (hasGitFileHeaders) {
    const bodyLines = lines.filter((line) => !/^(?:---|\+\+\+) (?:[ab]\/|\/dev\/null)/.test(line));
    return { kind: "hunks", sides: buildHunkSides(bodyLines) };
  }

  return { kind: "raw", content: diffText };
}

function regexOverlapsChangedSpan(regex: RegExp, side: DiffSideHunk): boolean {
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(side.text)) !== null) {
    const start = match.index;
    const end = match[0].length > 0 ? start + match[0].length : start + 1;
    if (side.changedSpans.some(([spanStart, spanEnd]) => start < spanEnd && end > spanStart)) {
      return true;
    }
    if (match[0].length === 0) {
      regex.lastIndex++;
    }
  }
  return false;
}

function matchesPreparedDiff(regex: RegExp, prepared: PreparedDiff): boolean {
  if (prepared.kind === "raw") {
    regex.lastIndex = 0;
    return regex.test(prepared.content);
  }
  return prepared.sides.some((side) => regexOverlapsChangedSpan(regex, side));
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
    if (r.caseSensitive !== undefined && typeof r.caseSensitive !== "boolean") {
      throw new Error(`one-way-doors rule '${r.id}' caseSensitive must be a boolean when provided.`);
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
      const flags = r.caseSensitive ? "g" : "gi";
      for (const pat of r.contentPatterns as string[]) {
        try {
          new RegExp(pat, flags);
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
      ...(r.caseSensitive !== undefined ? { caseSensitive: r.caseSensitive } : {}),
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
    pathMatchers: rule.paths.map((glob) => compileGlobMatcher(glob)),
    contentRegexes: (rule.contentPatterns ?? []).map((pat) => ({
      pattern: pat,
      regex: new RegExp(pat, rule.caseSensitive ? "g" : "gi"),
    })),
  }));

  const preparedCache = new Map<string, PreparedDiff>();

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

      let prepared = preparedCache.get(file);
      if (!prepared) {
        prepared = prepareDiffContent(diffEntry);
        preparedCache.set(file, prepared);
      }
      const hit = contentRegexes.find(({ regex }) => matchesPreparedDiff(regex, prepared));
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
