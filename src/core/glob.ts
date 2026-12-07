import picomatch from "picomatch";

const INTERCEPT_PREFIX_RE = /^((?:\(\.\.\.\)|\(\.\.\)|\(\.\))+)(.+)$/;
const ROUTE_GROUP_SEG_RE = /^\(([^()|*?{}[\]\\]+)\)$/;
const OPTIONAL_CATCH_ALL_SEG_RE = /^\[\[\.\.\.([A-Za-z0-9_-]+)\]\]$/;
const CATCH_ALL_SEG_RE = /^\[\.\.\.([A-Za-z0-9_-]+)\]$/;
const SINGLE_BRACKET_PARAM_RE = /^\[([A-Za-z0-9_-]+)\]$/;

function hasAscendingCharRange(inner: string): boolean {
  for (let i = 1; i < inner.length - 1; i++) {
    if (inner[i] === "-" && inner.charCodeAt(i - 1) <= inner.charCodeAt(i + 1)) {
      return true;
    }
  }
  return false;
}

function splitTopLevelCommas(content: string): string[] | null {
  const items: string[] = [];
  let braceDepth = 0;
  let bracketDepth = 0;
  let start = 0;
  let escaped = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "[" && braceDepth === 0) {
      bracketDepth++;
    } else if (ch === "]" && braceDepth === 0 && bracketDepth > 0) {
      bracketDepth--;
    } else if (bracketDepth === 0) {
      if (ch === "{") {
        braceDepth++;
      } else if (ch === "}" && braceDepth > 0) {
        braceDepth--;
      } else if (ch === "," && braceDepth === 0) {
        items.push(content.slice(start, i));
        start = i + 1;
      }
    }
  }

  if (items.length === 0) {
    return null;
  }
  items.push(content.slice(start));
  return items;
}

function hasMatchingOuterBraces(segment: string): boolean {
  if (!segment.startsWith("{") || !segment.endsWith("}")) {
    return false;
  }
  let braceDepth = 0;
  let bracketDepth = 0;
  let escaped = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
    } else if (bracketDepth === 0) {
      if (ch === "{") {
        braceDepth++;
      } else if (ch === "}") {
        braceDepth--;
        if (braceDepth === 0) {
          return i === segment.length - 1;
        }
      }
    }
  }

  return false;
}

function splitTopLevelSegments(pattern: string): string[] {
  const segments: string[] = [];
  let braceDepth = 0;
  let start = 0;
  let escaped = false;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "{") {
      braceDepth++;
    } else if (ch === "}" && braceDepth > 0) {
      braceDepth--;
    } else if (ch === "/" && braceDepth === 0) {
      segments.push(pattern.slice(start, i));
      start = i + 1;
    }
  }

  segments.push(pattern.slice(start));
  return segments;
}

function escapeSegment(segment: string, includeSingleBracketParams: boolean): string {
  if (hasMatchingOuterBraces(segment)) {
    const items = splitTopLevelCommas(segment.slice(1, -1));
    if (items) {
      return `{${items.map((item) => transformPattern(item, includeSingleBracketParams)).join(",")}}`;
    }
  }

  const interceptMatch = INTERCEPT_PREFIX_RE.exec(segment);
  if (interceptMatch && !interceptMatch[2]!.startsWith("|")) {
    const escapedPrefix = interceptMatch[1]!.replace(/[()]/g, "\\$&");
    return `${escapedPrefix}${escapeSegment(interceptMatch[2]!, includeSingleBracketParams)}`;
  }

  const groupMatch = ROUTE_GROUP_SEG_RE.exec(segment);
  if (groupMatch && segment !== "(.)" && segment !== "(..)" && segment !== "(...)") {
    return `\\(${groupMatch[1]!}\\)`;
  }

  const optCatchAllMatch = OPTIONAL_CATCH_ALL_SEG_RE.exec(segment);
  if (optCatchAllMatch) {
    return `\\[\\[...${optCatchAllMatch[1]!}\\]\\]`;
  }

  const catchAllMatch = CATCH_ALL_SEG_RE.exec(segment);
  if (catchAllMatch) {
    return `\\[...${catchAllMatch[1]!}\\]`;
  }

  if (includeSingleBracketParams) {
    const dynParamMatch = SINGLE_BRACKET_PARAM_RE.exec(segment);
    if (dynParamMatch) {
      const inner = dynParamMatch[1]!;
      if (
        !inner.startsWith("^") &&
        !inner.startsWith("!") &&
        !inner.startsWith("-") &&
        !inner.endsWith("-") &&
        !hasAscendingCharRange(inner)
      ) {
        return `\\[${inner}\\]`;
      }
    }
  }

  return segment;
}

function transformPattern(pattern: string, includeSingleBracketParams: boolean): string {
  if (pattern.startsWith("!") && !pattern.startsWith("!(")) {
    return `!${transformPattern(pattern.slice(1), includeSingleBracketParams)}`;
  }
  return splitTopLevelSegments(pattern)
    .map((segment) => escapeSegment(segment, includeSingleBracketParams))
    .join("/");
}

/**
 * Escape unambiguous Next.js App Router segments such as `(auth)`, brace-listed groups `{(auth),(shop)}`,
 * intercepting prefixes `(.)`/`(..)`/`(...)`, `[...slug]`, and `[[...slug]]` while keeping single-bracket
 * glob character classes intact.
 */
export function escapeUnambiguousNextSegments(pattern: string): string {
  return transformPattern(pattern, false);
}

/**
 * Escape literal Next.js App Router path segments including single-bracket `[id]` params when the
 * bracket content is not a glob character range (e.g., preserves `[a-z]`, `[ab-z]`, `[_a-zA-Z]`).
 * Hyphenated param names containing an ascending pair (such as `[page-id]`) should be escaped explicitly
 * as `\[page-id\]` so they are not treated as glob character ranges.
 */
export function escapeNextRouteSegments(pattern: string): string {
  return transformPattern(pattern, true);
}

/**
 * Compile a dot-enabled glob matcher supporting Next.js literal route-group and dynamic segment paths
 * without breaking picomatch character classes such as `[abc]`, `[ab-z]`, or `[_a-zA-Z]`.
 * Hyphenated single-bracket params with ascending pairs (e.g., `[page-id]`) must be explicitly escaped as `\[page-id\]`.
 */
export function compileGlobMatcher(pattern: string): (input: string) => boolean {
  const basePattern = escapeUnambiguousNextSegments(pattern);
  const paramPattern = escapeNextRouteSegments(pattern);
  const baseMatcher = picomatch(basePattern, { dot: true });
  if (paramPattern === basePattern) {
    return baseMatcher;
  }

  const paramMatcher = picomatch(paramPattern, { dot: true });
  const isNegatedGlob = pattern.startsWith("!") && !pattern.startsWith("!(");
  if (isNegatedGlob) {
    return (input: string) => baseMatcher(input) && (!input.includes("[") || paramMatcher(input));
  }

  return (input: string) => baseMatcher(input) || (input.includes("[") && paramMatcher(input));
}
