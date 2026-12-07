import ts from "typescript";

export interface SourceComment {
  value: string;
  isBlock: boolean;
  line: number;
  column: number;
}

export interface CommentViolation {
  line: number;
  column: number;
  kind: "unjustified-suppression" | "excuse-comment";
  text: string;
  message: string;
}

export interface FindSuppressionsOptions {
  requireConstraintTag?: boolean;
  selfSuppressingOnly?: boolean;
}

const ALWAYS_EXCUSE_PATTERNS = [
  "TODO",
  "FIXME",
  "HACK",
  "XXX",
  "workaround",
  "quick\\s*fix",
  "in\\s+case\\s+it",
  "larger\\s+change",
  "hacky",
  "don'?t\\s+touch",
];

const NON_JSDOC_EXCUSE_PATTERNS = ["for\\s+now", "temporary"];

export const ALWAYS_EXCUSE_RE = new RegExp(`\\b(?:${ALWAYS_EXCUSE_PATTERNS.join("|")})\\b`, "i");
export const NON_JSDOC_EXCUSE_RE = new RegExp(`\\b(?:${NON_JSDOC_EXCUSE_PATTERNS.join("|")})\\b`, "i");
export const SUPPRESSION_RE = /\b(?:eslint-disable(?:-next-line|-line)?|@ts-ignore|@ts-nocheck|@ts-expect-error)\b/i;

const CONSTRAINT_RE = /@constraint:\s*([\s\S]*)/i;
const DASH_REASON_RE = /(?:^|\s)-{2,}\s+([\s\S]+)$/;
const MIN_REASON_NON_WS_CHARS = 10;
const ESLINT_DIRECTIVE_PREFIX_RE = /^eslint-disable(?:-next-line|-line)?(?=$|[\s,])([\s\S]*)$/i;
const ESLINT_INLINE_CONFIG_RE = /^eslint\s+([\s\S]+)$/i;
const POTETOBUILD_INLINE_KEY_RE = /(?<![\w/-])(potetobuild\/[a-z0-9-]+)(?:["'])?\s*:\s*([^,}]*)/gi;
const ALLOWED_INLINE_SEVERITY_RE = /^(?:error|"error"|'error'|2)$/;
const SELF_TARGET_RULE_ID = "potetobuild/no-excuse-comments";

/**
 * Determine whether a comment is a non-empty JSDoc block docstring (`/** ... * /`).
 */
export function isJsDocComment(type: string, value: string): boolean {
  return type === "Block" && value.startsWith("*") && value.trim() !== "*";
}

/**
 * Check whether a comment or justification reason contains any banned excuse phrase.
 */
export function hasAnyExcusePhrase(text: string): boolean {
  return ALWAYS_EXCUSE_RE.test(text) || NON_JSDOC_EXCUSE_RE.test(text);
}

/**
 * Check whether a suppression comment carries an explicit `@constraint: <reason>` without excuse wording.
 */
export function hasValidConstraintTag(text: string): boolean {
  const match = CONSTRAINT_RE.exec(text);
  if (!match) return false;
  const reason = match[1]!.trim();
  return reason.length > 0 && !hasAnyExcusePhrase(reason);
}

/**
 * Check whether a suppression comment carries a substantive `-- <reason>` (>=10 non-whitespace chars)
 * without excuse wording.
 */
export function hasValidDashReason(text: string): boolean {
  const match = DASH_REASON_RE.exec(text);
  if (!match) return false;
  const reason = match[1]!.trim();
  const nonWsLen = reason.replace(/\s+/g, "").length;
  return nonWsLen >= MIN_REASON_NON_WS_CHARS && /[\p{L}\p{N}]/u.test(reason) && !hasAnyExcusePhrase(reason);
}

/**
 * Return whether a suppression comment satisfies either `@constraint:` or (unless required) `-- <reason>`.
 */
export function isSuppressionJustified(text: string, requireConstraintTag = false): boolean {
  return requireConstraintTag
    ? hasValidConstraintTag(text)
    : hasValidConstraintTag(text) || hasValidDashReason(text);
}

/**
 * Build the diagnostic message used for an unjustified lint or type suppression comment.
 */
export function suppressionErrorMessage(requireConstraintTag = false): string {
  return requireConstraintTag
    ? "Suppressions (eslint-disable / inline eslint / @ts-*) require an explicit '-- @constraint: <reason>' justification without workaround wording; fix the root cause instead."
    : "Suppressions (eslint-disable / inline eslint / @ts-*) require a substantive '-- <reason>' (>=10 chars) or '-- @constraint: <reason>' justification without workaround wording; fix the root cause instead.";
}

function decodeInlineJsonEscapes(text: string): string {
  return text.replace(/\\(\\|u([0-9a-fA-F]{4})|\/)/g, (_m, body: string, hex?: string) => {
    if (body === "\\") return "\\";
    if (hex !== undefined) return String.fromCharCode(Number.parseInt(hex, 16));
    return "/";
  });
}

/**
 * Extract `potetobuild/*` rule IDs overridden by an inline ESLint block configuration comment
 * to any setting other than plain scalar error (`error`, `"error"`, `'error'`, or `2`).
 */
export function getDisabledPotetoBuildInlineRules(commentValue: string, isBlock = true): string[] {
  if (!isBlock) {
    return [];
  }
  const match = ESLINT_INLINE_CONFIG_RE.exec(commentValue.trim());
  if (!match) {
    return [];
  }
  const rawConfig = match[1] ?? "";
  const descMatch = /(?:^|\s)-{2,}(?:\s|$)/.exec(rawConfig);
  const configPart = (descMatch ? rawConfig.slice(0, descMatch.index) : rawConfig).trim();
  const decoded = decodeInlineJsonEscapes(configPart);
  const overridden: string[] = [];
  for (const ruleMatch of decoded.matchAll(POTETOBUILD_INLINE_KEY_RE)) {
    const ruleId = ruleMatch[1];
    const rawValue = (ruleMatch[2] ?? "").trim();
    if (ruleId && !ALLOWED_INLINE_SEVERITY_RE.test(rawValue)) {
      overridden.push(ruleId);
    }
  }
  return overridden;
}

/**
 * Return true if a comment is any lint/type suppression or an inline ESLint block comment that turns off
 * a `potetobuild/*` rule.
 */
export function isSuppressionComment(commentValue: string, isBlock = true): boolean {
  return SUPPRESSION_RE.test(commentValue) || getDisabledPotetoBuildInlineRules(commentValue, isBlock).length > 0;
}

/**
 * Return true if a comment disables ESLint rules broadly, explicitly disables
 * `potetobuild/no-excuse-comments`, or disables any `potetobuild/*` rule via inline config.
 */
export function isSelfSuppressingEslintDirective(commentValue: string, isBlock = true): boolean {
  if (getDisabledPotetoBuildInlineRules(commentValue, isBlock).length > 0) {
    return true;
  }

  const match = ESLINT_DIRECTIVE_PREFIX_RE.exec(commentValue.trim());
  if (!match) {
    return false;
  }

  const rest = match[1] ?? "";
  const descMatch = /(?:^|\s)-{2,}(?:\s|$)/.exec(rest);
  const ruleListRaw = (descMatch ? rest.slice(0, descMatch.index) : rest).trim();
  if (ruleListRaw.length === 0) {
    return true;
  }

  const rules = ruleListRaw
    .split(",")
    .map((rule) => rule.trim().replace(/^(['"]?)(.*)\1$/s, "$2"))
    .filter((rule) => rule.length > 0);
  if (rules.length === 0) {
    return true;
  }

  return rules.some((rule) => rule === SELF_TARGET_RULE_ID);
}

function scriptKindForCommentScan(fileName: string): ts.ScriptKind | undefined {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return undefined;
}

/**
 * Extract genuine JS/TS/JSX comments using the TypeScript AST so string literals, template text,
 * regex literals, and JSX text content are never treated as comments.
 */
export function extractSourceComments(source: string, fileName = "file.tsx"): SourceComment[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForCommentScan(fileName)
  );
  const seen = new Map<number, ts.CommentRange>();
  const jsxTextSpans: Array<{ pos: number; end: number }> = [];
  const checkedStarts = new Set<number>();
  const checkedEnds = new Set<number>();

  function recordRanges(ranges: ts.CommentRange[] | undefined): void {
    if (!ranges) return;
    for (const range of ranges) {
      if (!seen.has(range.pos)) {
        seen.set(range.pos, range);
      }
    }
  }

  function visit(node: ts.Node): void {
    if (ts.isJsxText(node)) {
      jsxTextSpans.push({ pos: node.pos, end: node.end });
      return;
    }
    if (!checkedStarts.has(node.pos)) {
      checkedStarts.add(node.pos);
      recordRanges(ts.getLeadingCommentRanges(sourceFile.text, node.pos));
    }
    if (!checkedEnds.has(node.end)) {
      checkedEnds.add(node.end);
      recordRanges(ts.getTrailingCommentRanges(sourceFile.text, node.end));
    }
    for (const child of node.getChildren(sourceFile)) {
      visit(child);
    }
  }

  visit(sourceFile);

  const sortedRanges = [...seen.values()]
    .filter((range) => !jsxTextSpans.some((span) => range.pos < span.end && range.end > span.pos))
    .sort((a, b) => a.pos - b.pos);
  return sortedRanges.map((range) => {
    const raw = sourceFile.text.slice(range.pos, range.end);
    const isBlock = range.kind === ts.SyntaxKind.MultiLineCommentTrivia;
    const value = isBlock ? raw.slice(2, -2) : raw.slice(2);
    const loc = sourceFile.getLineAndCharacterOfPosition(range.pos);
    return {
      value,
      isBlock,
      line: loc.line + 1,
      column: loc.character + 1,
    };
  });
}

/**
 * Scan TypeScript/JavaScript source for unjustified lint/type suppression comments.
 * Set `selfSuppressingOnly: true` for out-of-band enforcement of bare or self-targeting
 * ESLint disable directives that suppress ESLint before `no-excuse-comments` can run.
 */
export function findUnjustifiedSuppressions(
  source: string,
  fileName = "file.tsx",
  options: FindSuppressionsOptions = {}
): CommentViolation[] {
  const requireConstraintTag = options.requireConstraintTag ?? false;
  const selfSuppressingOnly = options.selfSuppressingOnly ?? false;
  const comments = extractSourceComments(source, fileName);
  const violations: CommentViolation[] = [];

  for (const comment of comments) {
    if (!isSuppressionComment(comment.value, comment.isBlock)) {
      continue;
    }
    if (selfSuppressingOnly && !isSelfSuppressingEslintDirective(comment.value, comment.isBlock)) {
      continue;
    }
    if (!isSuppressionJustified(comment.value, requireConstraintTag)) {
      violations.push({
        line: comment.line,
        column: comment.column,
        kind: "unjustified-suppression",
        text: comment.value.trim(),
        message: suppressionErrorMessage(requireConstraintTag),
      });
    }
  }

  return violations;
}
