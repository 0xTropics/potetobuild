import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { compileGlobMatcher } from "./glob.js";

export type FileDirective = "use client" | "use server";

export interface BoundaryRule {
  id: string;
  from: string;
  fromDirective?: FileDirective;
  disallow: string[];
  allowTypeOnly?: boolean;
  message: string;
}

export interface BoundaryRuleStats {
  ruleId: string;
  matchedFiles: number;
}

export interface BoundaryCheckReport {
  violations: BoundaryViolation[];
  ruleStats: BoundaryRuleStats[];
  warnings: string[];
  checkedFiles: number;
}

export interface BoundariesConfig {
  version: 1;
  include: string[];
  ignore?: string[];
  rules: BoundaryRule[];
}

export interface ExtractedImport {
  specifier: string;
  line: number;
  isTypeOnly: boolean;
  kind: "import" | "export" | "dynamic-import" | "require";
}

export interface BoundaryViolation {
  file: string;
  line: number;
  specifier: string;
  resolvedTarget: string;
  ruleId: string;
  message: string;
}

export interface TsconfigPathAliases {
  baseUrl?: string;
  paths: Record<string, string[]>;
}

function scriptKindForFile(fileName: string): ts.ScriptKind {
  const ext = path.posix.extname(fileName.toLowerCase());
  switch (ext) {
    case ".ts":
    case ".mts":
    case ".cts":
      return ts.ScriptKind.TS;
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TSX;
  }
}

function isNamedTypeOnlyImport(clause: ts.ImportClause | undefined): boolean {
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length === 0) {
    return false;
  }
  return bindings.elements.every((el) => el.isTypeOnly);
}

function isNamedTypeOnlyExport(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  if (!node.exportClause || !ts.isNamedExports(node.exportClause) || node.exportClause.elements.length === 0) {
    return false;
  }
  return node.exportClause.elements.every((el) => el.isTypeOnly);
}

function readSpecifierArg(arg: ts.Expression): string | null {
  if (ts.isStringLiteralLike(arg)) {
    return arg.text;
  }
  if (ts.isTemplateExpression(arg) && arg.head.text.length > 0) {
    return `${arg.head.text}*`;
  }
  return null;
}

function detectDirectiveFromSourceFile(sourceFile: ts.SourceFile): FileDirective | null {
  for (const stmt of sourceFile.statements) {
    if (!ts.isExpressionStatement(stmt) || !ts.isStringLiteral(stmt.expression)) {
      break;
    }
    // Use raw source slice (not decoded .text) so escaped sequences like "use\x20client" match ESTree node.directive parity.
    const raw = stmt.expression.getText(sourceFile);
    const text = raw.slice(1, -1);
    if (text === "use client" || text === "use server") {
      return text;
    }
  }
  return null;
}

/**
 * Inspect top-level leading directive prologues in a TS/JS source file for `"use client"` or `"use server"`.
 */
export function detectFileDirective(source: string, fileName = "file.tsx"): FileDirective | null {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    false,
    scriptKindForFile(fileName)
  );
  return detectDirectiveFromSourceFile(sourceFile);
}

/**
 * Extract static, type-only, re-export, dynamic import, and require specifiers using the TypeScript AST.
 */
export function extractImports(source: string, fileName = "file.tsx"): ExtractedImport[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForFile(fileName)
  );
  const found: Array<ExtractedImport & { offset: number }> = [];

  function lineAt(pos: number): number {
    return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
  }

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const pos = node.getStart(sourceFile);
      found.push({
        specifier: node.moduleSpecifier.text,
        line: lineAt(pos),
        isTypeOnly: isNamedTypeOnlyImport(node.importClause),
        kind: "import",
        offset: pos,
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const pos = node.getStart(sourceFile);
      found.push({
        specifier: node.moduleSpecifier.text,
        line: lineAt(pos),
        isTypeOnly: isNamedTypeOnlyExport(node),
        kind: "export",
        offset: pos,
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      const pos = node.getStart(sourceFile);
      found.push({
        specifier: node.moduleReference.expression.text,
        line: lineAt(pos),
        isTypeOnly: node.isTypeOnly,
        kind: "require",
        offset: pos,
      });
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0]!;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const spec = readSpecifierArg(firstArg);
        if (spec !== null) {
          const pos = node.getStart(sourceFile);
          found.push({
            specifier: spec,
            line: lineAt(pos),
            isTypeOnly: false,
            kind: "dynamic-import",
            offset: pos,
          });
        }
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
        const spec = readSpecifierArg(firstArg);
        if (spec !== null) {
          const pos = node.getStart(sourceFile);
          found.push({
            specifier: spec,
            line: lineAt(pos),
            isTypeOnly: false,
            kind: "require",
            offset: pos,
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  found.sort((a, b) => a.offset - b.offset);
  return found.map((item) => ({
    specifier: item.specifier,
    line: item.line,
    isTypeOnly: item.isTypeOnly,
    kind: item.kind,
  }));
}

/**
 * Parse and validate a `.verify/boundaries.json` configuration.
 */
export function parseBoundariesConfig(jsonText: string): BoundariesConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid JSON in boundaries config: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("boundaries config must be a JSON object.");
  }

  const record = raw as Record<string, unknown>;
  if (record.version !== 1) {
    throw new Error(`boundaries config version must be 1, got ${String(record.version)}.`);
  }
  if (!Array.isArray(record.include) || record.include.length === 0 || record.include.some((x) => typeof x !== "string")) {
    throw new Error("boundaries config 'include' must be a non-empty string array.");
  }
  if (record.ignore !== undefined && (!Array.isArray(record.ignore) || record.ignore.some((x) => typeof x !== "string"))) {
    throw new Error("boundaries config 'ignore' must be a string array when provided.");
  }
  if (!Array.isArray(record.rules)) {
    throw new Error("boundaries config 'rules' must be an array.");
  }

  const rules: BoundaryRule[] = record.rules.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`boundaries rule[${idx}] must be an object.`);
    }
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || r.id.trim().length === 0) {
      throw new Error(`boundaries rule[${idx}] is missing a non-empty 'id'.`);
    }
    if (typeof r.from !== "string" || r.from.trim().length === 0) {
      throw new Error(`boundaries rule '${r.id}' is missing a non-empty 'from' glob.`);
    }
    if (r.fromDirective !== undefined && r.fromDirective !== "use client" && r.fromDirective !== "use server") {
      throw new Error(
        `boundaries rule '${r.id}' 'fromDirective' must be 'use client' or 'use server', got ${String(r.fromDirective)}.`
      );
    }
    if (!Array.isArray(r.disallow) || r.disallow.length === 0 || r.disallow.some((x) => typeof x !== "string")) {
      throw new Error(`boundaries rule '${r.id}' 'disallow' must be a non-empty string array.`);
    }
    if (r.allowTypeOnly !== undefined && typeof r.allowTypeOnly !== "boolean") {
      throw new Error(`boundaries rule '${r.id}' 'allowTypeOnly' must be a boolean.`);
    }
    if (typeof r.message !== "string" || r.message.trim().length === 0) {
      throw new Error(`boundaries rule '${r.id}' is missing a non-empty 'message'.`);
    }
    return {
      id: r.id.trim(),
      from: r.from.trim(),
      ...(r.fromDirective !== undefined ? { fromDirective: r.fromDirective } : {}),
      disallow: (r.disallow as string[]).map((d) => d.trim()),
      allowTypeOnly: r.allowTypeOnly ?? false,
      message: r.message.trim(),
    };
  });

  return {
    version: 1,
    include: [...(record.include as string[])],
    ...(record.ignore ? { ignore: [...(record.ignore as string[])] } : {}),
    rules,
  };
}

function normalizePosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

interface RawPathEntry {
  targets: string[];
  definedInDir: string;
}

interface RawTsconfigChain {
  baseUrlDir?: string;
  baseUrl?: string;
  paths: Record<string, RawPathEntry>;
}

function readTsconfigRawChain(
  configPath: string,
  visited = new Set<string>()
): RawTsconfigChain {
  const absConfig = path.resolve(configPath);
  if (visited.has(absConfig) || !fs.existsSync(absConfig)) {
    return { paths: {} };
  }
  visited.add(absConfig);

  const readRes = ts.readConfigFile(absConfig, ts.sys.readFile);
  if (readRes.error || !readRes.config || typeof readRes.config !== "object") {
    return { paths: {} };
  }

  const cfg = readRes.config as {
    extends?: string | string[];
    compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
  };

  const extendsList = Array.isArray(cfg.extends)
    ? cfg.extends
    : typeof cfg.extends === "string"
      ? [cfg.extends]
      : [];

  let inherited: RawTsconfigChain = { paths: {} };
  for (const ext of extendsList) {
    if (typeof ext !== "string" || !ext.startsWith(".")) continue;
    const extPath = path.resolve(path.dirname(absConfig), ext);
    const candidate = fs.existsSync(extPath) ? extPath : `${extPath}.json`;
    const parent = readTsconfigRawChain(candidate, visited);
    inherited = {
      ...(parent.baseUrl !== undefined
        ? { baseUrl: parent.baseUrl }
        : inherited.baseUrl !== undefined
          ? { baseUrl: inherited.baseUrl }
          : {}),
      ...(parent.baseUrlDir !== undefined
        ? { baseUrlDir: parent.baseUrlDir }
        : inherited.baseUrlDir !== undefined
          ? { baseUrlDir: inherited.baseUrlDir }
          : {}),
      paths: {
        ...inherited.paths,
        ...parent.paths,
      },
    };
  }

  const ownOptions = cfg.compilerOptions ?? {};
  const ownDir = path.dirname(absConfig);
  const mergedPaths: Record<string, RawPathEntry> = { ...inherited.paths };
  for (const [pattern, targets] of Object.entries(ownOptions.paths ?? {})) {
    if (Array.isArray(targets)) {
      mergedPaths[pattern] = { targets, definedInDir: ownDir };
    }
  }

  const baseUrl = ownOptions.baseUrl ?? inherited.baseUrl;
  const baseUrlDir = ownOptions.baseUrl ? ownDir : inherited.baseUrlDir;
  return {
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(baseUrlDir !== undefined ? { baseUrlDir } : {}),
    paths: mergedPaths,
  };
}

/**
 * Load `compilerOptions.baseUrl` and `compilerOptions.paths` from `tsconfig.json` in `rootDir`.
 */
export function loadTsconfigPathAliases(rootDir: string): TsconfigPathAliases {
  const absRoot = path.resolve(rootDir);
  const tsconfigPath = path.join(absRoot, "tsconfig.json");
  if (!fs.existsSync(tsconfigPath)) {
    return { paths: {} };
  }
  const chain = readTsconfigRawChain(tsconfigPath);
  let absBaseDir: string | undefined;
  let normalizedBaseUrl: string | undefined;
  if (chain.baseUrl !== undefined && chain.baseUrlDir !== undefined) {
    absBaseDir = path.resolve(chain.baseUrlDir, chain.baseUrl);
    const rel = path.relative(absRoot, absBaseDir).replace(/\\/g, "/");
    normalizedBaseUrl = rel === "." ? "" : rel;
  }

  const resolvedPaths: Record<string, string[]> = {};
  for (const [pattern, entry] of Object.entries(chain.paths)) {
    const anchorDir = absBaseDir ?? entry.definedInDir;
    resolvedPaths[pattern] = entry.targets.map((t) =>
      normalizePosix(path.relative(absRoot, path.resolve(anchorDir, t)))
    );
  }

  return {
    ...(normalizedBaseUrl !== undefined ? { baseUrl: normalizedBaseUrl } : {}),
    paths: resolvedPaths,
  };
}

function findExistingOnDisk(rootDir: string, relCandidate: string): string | null {
  const clean = normalizePosix(relCandidate);
  const candidates: string[] = [clean];
  const ext = path.posix.extname(clean);
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
    const stem = clean.slice(0, -ext.length);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  } else if (!ext) {
    candidates.push(
      `${clean}.ts`,
      `${clean}.tsx`,
      `${clean}.js`,
      `${clean}.mjs`,
      `${clean}/index.ts`,
      `${clean}/index.tsx`,
      `${clean}/index.js`
    );
  }

  for (const cand of candidates) {
    const abs = path.resolve(rootDir, cand);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return normalizePosix(cand);
    }
  }
  return null;
}

function resolveWithFallback(rootDir: string | undefined, relCandidate: string): string {
  const norm = normalizePosix(relCandidate);
  if (!rootDir) return norm;
  return findExistingOnDisk(rootDir, norm) ?? norm;
}

function matchAliasPattern(pattern: string, specifier: string): string | null {
  const starIdx = pattern.indexOf("*");
  if (starIdx === -1) {
    return pattern === specifier ? "" : null;
  }
  const prefix = pattern.slice(0, starIdx);
  const suffix = pattern.slice(starIdx + 1);
  if (specifier.length < prefix.length + suffix.length) {
    return null;
  }
  if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
    return specifier.slice(prefix.length, specifier.length - suffix.length);
  }
  return null;
}

/**
 * Resolve an import specifier relative to `importerRelPath` within `rootDir`, honoring `tsconfig` path aliases.
 */
export function resolveSpecifierTarget(
  importerRelPath: string,
  specifier: string,
  rootDir?: string,
  pathAliases?: TsconfigPathAliases
): string {
  const importerNorm = normalizePosix(importerRelPath);

  if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
    const dir = path.posix.dirname(importerNorm);
    const joined = path.posix.normalize(path.posix.join(dir === "." ? "" : dir, specifier));
    return resolveWithFallback(rootDir, joined);
  }

  if (specifier.startsWith("/")) {
    return resolveWithFallback(rootDir, specifier.slice(1));
  }

  if (pathAliases && Object.keys(pathAliases.paths).length > 0) {
    const sortedPatterns = Object.keys(pathAliases.paths).sort((a, b) => b.length - a.length);
    for (const pattern of sortedPatterns) {
      const captured = matchAliasPattern(pattern, specifier);
      if (captured === null) continue;
      const targets = pathAliases.paths[pattern] ?? [];
      const candidates = targets.map((t) => {
        const replaced = t.includes("*") ? t.replace("*", captured) : t;
        return normalizePosix(replaced);
      });
      if (rootDir) {
        for (const cand of candidates) {
          const hit = findExistingOnDisk(rootDir, cand);
          if (hit) return hit;
        }
      }
      if (candidates[0]) {
        return candidates[0];
      }
    }
  }

  if (specifier.startsWith("@/")) {
    const rest = specifier.slice(2);
    if (rootDir) {
      const srcHit = findExistingOnDisk(rootDir, `src/${rest}`);
      if (srcHit) return srcHit;
      const rootHit = findExistingOnDisk(rootDir, rest);
      if (rootHit) return rootHit;
    }
    return normalizePosix(`src/${rest}`);
  }

  if (rootDir && pathAliases?.baseUrl !== undefined) {
    const baseCandidate = normalizePosix(
      pathAliases.baseUrl ? path.posix.join(pathAliases.baseUrl, specifier) : specifier
    );
    const hit = findExistingOnDisk(rootDir, baseCandidate);
    if (hit) return hit;
  }

  return specifier;
}

function matchesRuleTarget(
  rule: BoundaryRule,
  fromMatcher: (input: string) => boolean,
  fileNorm: string,
  fileDirective: FileDirective | null | undefined
): boolean {
  if (!fromMatcher(fileNorm)) return false;
  if (rule.fromDirective === undefined) return true;
  return fileDirective === rule.fromDirective;
}

/**
 * Evaluate extracted imports from one file against boundary rules.
 */
export function evaluateFileImportsAgainstRules(
  importerRelPath: string,
  imports: ExtractedImport[],
  rules: BoundaryRule[],
  rootDir?: string,
  pathAliases?: TsconfigPathAliases,
  fileDirective?: FileDirective | null
): BoundaryViolation[] {
  const fileNorm = normalizePosix(importerRelPath);
  const violations: BoundaryViolation[] = [];

  const applicable = rules
    .filter((rule) => matchesRuleTarget(rule, compileGlobMatcher(rule.from), fileNorm, fileDirective))
    .map((rule) => ({
      rule,
      disallowMatchers: rule.disallow.map((glob) => compileGlobMatcher(glob)),
    }));

  if (applicable.length === 0) return violations;

  for (const imp of imports) {
    const resolvedTarget = resolveSpecifierTarget(fileNorm, imp.specifier, rootDir, pathAliases);
    for (const { rule, disallowMatchers } of applicable) {
      if (rule.allowTypeOnly === true && imp.isTypeOnly) {
        continue;
      }
      if (disallowMatchers.some((isMatch) => isMatch(resolvedTarget))) {
        violations.push({
          file: fileNorm,
          line: imp.line,
          specifier: imp.specifier,
          resolvedTarget,
          ruleId: rule.id,
          message: rule.message,
        });
      }
    }
  }

  return violations;
}

function collectMatchingFiles(rootDir: string, include: string[], ignore: string[]): string[] {
  const includeMatchers = include.map((g) => compileGlobMatcher(g));
  const ignoreMatchers = ignore.map((g) => compileGlobMatcher(g));
  const results: string[] = [];

  function walk(absDir: string, relDir: string): void {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      if (ignoreMatchers.some((m) => m(relPath) || m(`${relPath}/`))) continue;

      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath, relPath);
      } else if (entry.isFile()) {
        if (includeMatchers.some((m) => m(relPath))) {
          results.push(relPath);
        }
      }
    }
  }

  walk(rootDir, "");
  results.sort();
  return results;
}

/**
 * Collect sorted workspace-relative POSIX paths matching the boundaries include/ignore globs.
 */
export function collectBoundaryFiles(rootDir: string, config: BoundariesConfig): string[] {
  return collectMatchingFiles(path.resolve(rootDir), config.include, config.ignore ?? []);
}

/**
 * Check all matching source files in `rootDir` against the boundaries configuration and report rule match stats.
 */
export function checkBoundariesWithReport(rootDir: string, config: BoundariesConfig): BoundaryCheckReport {
  const absRoot = path.resolve(rootDir);
  const files = collectMatchingFiles(absRoot, config.include, config.ignore ?? []);
  const aliases = loadTsconfigPathAliases(absRoot);
  const allViolations: BoundaryViolation[] = [];

  const compiled = config.rules.map((rule) => ({
    rule,
    fromMatcher: compileGlobMatcher(rule.from),
    disallowMatchers: rule.disallow.map((glob) => compileGlobMatcher(glob)),
    matchedFiles: 0,
  }));

  for (const relFile of files) {
    const fileNorm = normalizePosix(relFile);
    const needDirectiveCheck = compiled.some((c) => c.rule.fromDirective !== undefined && c.fromMatcher(fileNorm));
    const potentialMatch = compiled.some((c) => c.fromMatcher(fileNorm));
    if (!potentialMatch) continue;

    const content = fs.readFileSync(path.join(absRoot, relFile), "utf8");
    const fileDirective = needDirectiveCheck ? detectFileDirective(content, relFile) : null;

    const applicable = compiled.filter((entry) =>
      matchesRuleTarget(entry.rule, entry.fromMatcher, fileNorm, fileDirective)
    );
    if (applicable.length === 0) continue;

    for (const entry of applicable) {
      entry.matchedFiles++;
    }

    const imports = extractImports(content, relFile);
    for (const imp of imports) {
      const resolvedTarget = resolveSpecifierTarget(fileNorm, imp.specifier, absRoot, aliases);
      for (const entry of applicable) {
        if (entry.rule.allowTypeOnly === true && imp.isTypeOnly) {
          continue;
        }
        if (entry.disallowMatchers.some((isMatch) => isMatch(resolvedTarget))) {
          allViolations.push({
            file: fileNorm,
            line: imp.line,
            specifier: imp.specifier,
            resolvedTarget,
            ruleId: entry.rule.id,
            message: entry.rule.message,
          });
        }
      }
    }
  }

  const ruleStats: BoundaryRuleStats[] = compiled.map((entry) => ({
    ruleId: entry.rule.id,
    matchedFiles: entry.matchedFiles,
  }));

  const warnings: string[] = [];
  for (const entry of compiled) {
    if (entry.matchedFiles === 0) {
      const directiveNote = entry.rule.fromDirective ? `, fromDirective '${entry.rule.fromDirective}'` : "";
      warnings.push(`Boundary rule '${entry.rule.id}' (${entry.rule.from}${directiveNote}) matched 0 files.`);
    }
  }

  return {
    violations: allViolations,
    ruleStats,
    warnings,
    checkedFiles: files.length,
  };
}

/**
 * Check all matching source files in `rootDir` against the boundaries configuration.
 */
export function checkBoundariesInDir(rootDir: string, config: BoundariesConfig): BoundaryViolation[] {
  return checkBoundariesWithReport(rootDir, config).violations;
}
