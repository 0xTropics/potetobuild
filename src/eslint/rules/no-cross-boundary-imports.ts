import fs from "node:fs";
import path from "node:path";
import type { Rule } from "eslint";
import {
  type BoundaryRule,
  type ExtractedImport,
  type FileDirective,
  type TsconfigPathAliases,
  evaluateFileImportsAgainstRules,
  loadTsconfigPathAliases,
  parseBoundariesConfig,
} from "../../core/boundaries.js";

export interface CrossBoundaryRuleOptions {
  rootDir?: string;
  rules?: BoundaryRule[];
}

interface CachedConfig {
  mtimeNs: bigint;
  size: bigint;
  rules: BoundaryRule[];
}

interface CachedAliases {
  mtimeNs: bigint;
  size: bigint;
  aliases: TsconfigPathAliases;
}

interface TSImportSpec {
  importKind?: "type" | "value";
}

interface TSImportDecl {
  importKind?: "type" | "value";
  source: { value: unknown };
  specifiers: TSImportSpec[];
  loc?: { start: { line: number } } | null;
}

interface TSExportSpec {
  exportKind?: "type" | "value";
}

interface TSExportDecl {
  exportKind?: "type" | "value";
  source?: { value: unknown } | null;
  specifiers?: TSExportSpec[];
  loc?: { start: { line: number } } | null;
}

interface TSImportEqualsDecl {
  importKind?: "type" | "value";
  moduleReference?: {
    type?: string;
    expression?: unknown;
  };
  loc?: { start: { line: number } } | null;
}

const configCache = new Map<string, CachedConfig>();
const aliasesCache = new Map<string, CachedAliases>();

function loadRulesFromDisk(rootDir: string): BoundaryRule[] {
  const configPath = path.join(rootDir, ".verify", "boundaries.json");
  if (!fs.existsSync(configPath)) {
    return [];
  }
  const stat = fs.statSync(configPath, { bigint: true });
  const cached = configCache.get(configPath);
  if (cached && cached.mtimeNs === stat.mtimeNs && cached.size === stat.size) {
    return cached.rules;
  }
  const parsed = parseBoundariesConfig(fs.readFileSync(configPath, "utf8"));
  configCache.set(configPath, { mtimeNs: stat.mtimeNs, size: stat.size, rules: parsed.rules });
  return parsed.rules;
}

function loadAliasesCached(rootDir: string): TsconfigPathAliases {
  const tsconfigPath = path.join(rootDir, "tsconfig.json");
  if (!fs.existsSync(tsconfigPath)) {
    return { paths: {} };
  }
  const stat = fs.statSync(tsconfigPath, { bigint: true });
  const cached = aliasesCache.get(tsconfigPath);
  if (cached && cached.mtimeNs === stat.mtimeNs && cached.size === stat.size) {
    return cached.aliases;
  }
  const aliases = loadTsconfigPathAliases(rootDir);
  aliasesCache.set(tsconfigPath, { mtimeNs: stat.mtimeNs, size: stat.size, aliases });
  return aliases;
}

function isTypeOnlyImportDecl(node: TSImportDecl): boolean {
  if (node.importKind === "type") return true;
  if (node.specifiers.length === 0) return false;
  return node.specifiers.every((spec) => spec.importKind === "type");
}

function isTypeOnlyExportDecl(node: TSExportDecl): boolean {
  if (node.exportKind === "type") return true;
  if (!node.specifiers || node.specifiers.length === 0) return false;
  return node.specifiers.every((spec) => spec.exportKind === "type");
}

interface TemplateLikeNode {
  type?: string;
  value?: unknown;
  expressions?: unknown[];
  quasis?: Array<{ value: { cooked?: string | null; raw: string } }>;
}

function extractStringOrTemplateSpecifier(expr: unknown): string | null {
  if (!expr || typeof expr !== "object") return null;
  const node = expr as TemplateLikeNode;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateLiteral" && Array.isArray(node.quasis) && node.quasis.length > 0) {
    const first = node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw;
    if (typeof first !== "string" || first.length === 0) return null;
    if (Array.isArray(node.expressions) && node.expressions.length === 0 && node.quasis.length === 1) {
      return first;
    }
    return `${first}*`;
  }
  return null;
}

function resolveImporterRelPath(filename: string, rootDir: string): string | null {
  if (!filename || filename === "<input>" || filename === "<text>") {
    return null;
  }
  if (path.isAbsolute(filename)) {
    const rel = path.relative(rootDir, filename).replace(/\\/g, "/");
    if (rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) return null;
    return rel;
  }
  return filename.replace(/\\/g, "/").replace(/^\.\//, "");
}

function detectEstreeDirective(programBody: unknown): FileDirective | null {
  if (!Array.isArray(programBody)) return null;
  for (const stmt of programBody) {
    if (!stmt || typeof stmt !== "object") break;
    const node = stmt as {
      type?: string;
      directive?: unknown;
    };
    if (node.type !== "ExpressionStatement" || typeof node.directive !== "string") {
      break;
    }
    if (node.directive === "use client" || node.directive === "use server") {
      return node.directive;
    }
  }
  return null;
}

export const noCrossBoundaryImportsRule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "Enforce directional module boundaries defined in .verify/boundaries.json.",
    },
    schema: [
      {
        type: "object",
        properties: {
          rootDir: { type: "string" },
          rules: { type: "array" },
        },
        additionalProperties: false,
      },
    ],
  },

  create(context) {
    const opts = (context.options[0] as CrossBoundaryRuleOptions | undefined) ?? {};
    const rootDir = path.resolve(opts.rootDir ?? context.cwd);
    const importerRel = resolveImporterRelPath(context.filename, rootDir);
    if (!importerRel) {
      return {};
    }

    const rules = opts.rules ?? loadRulesFromDisk(rootDir);
    if (rules.length === 0) {
      return {};
    }
    const aliases = loadAliasesCached(rootDir);
    const fileDirective = detectEstreeDirective((context.sourceCode.ast as { body?: unknown[] }).body);

    function checkSpecifier(
      node: Rule.Node,
      specifier: string,
      isTypeOnly: boolean,
      kind: ExtractedImport["kind"]
    ): void {
      const line = node.loc?.start.line ?? 1;
      const violations = evaluateFileImportsAgainstRules(
        importerRel!,
        [{ specifier, line, isTypeOnly, kind }],
        rules,
        rootDir,
        aliases,
        fileDirective
      );
      for (const v of violations) {
        context.report({
          node,
          message: `[${v.ruleId}] ${v.message} (imported '${v.specifier}' -> '${v.resolvedTarget}')`,
        });
      }
    }

    return {
      ImportDeclaration(node) {
        const tsNode = node as unknown as TSImportDecl;
        if (typeof tsNode.source.value !== "string") return;
        checkSpecifier(node as unknown as Rule.Node, tsNode.source.value, isTypeOnlyImportDecl(tsNode), "import");
      },

      ExportNamedDeclaration(node) {
        const tsNode = node as unknown as TSExportDecl;
        if (!tsNode.source || typeof tsNode.source.value !== "string") return;
        checkSpecifier(
          node as unknown as Rule.Node,
          tsNode.source.value,
          isTypeOnlyExportDecl(tsNode),
          "export"
        );
      },

      ExportAllDeclaration(node) {
        const tsNode = node as unknown as TSExportDecl;
        if (!tsNode.source || typeof tsNode.source.value !== "string") return;
        checkSpecifier(
          node as unknown as Rule.Node,
          tsNode.source.value,
          isTypeOnlyExportDecl(tsNode),
          "export"
        );
      },

      ImportExpression(node) {
        const spec = extractStringOrTemplateSpecifier(node.source);
        if (spec !== null) {
          checkSpecifier(node as unknown as Rule.Node, spec, false, "dynamic-import");
        }
      },

      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          node.arguments.length >= 1
        ) {
          const spec = extractStringOrTemplateSpecifier(node.arguments[0]);
          if (spec !== null) {
            checkSpecifier(node as unknown as Rule.Node, spec, false, "require");
          }
        }
      },

      TSImportEqualsDeclaration(node: Rule.Node) {
        const tsNode = node as unknown as TSImportEqualsDecl;
        if (tsNode.moduleReference?.type === "TSExternalModuleReference") {
          const spec = extractStringOrTemplateSpecifier(tsNode.moduleReference.expression);
          if (spec !== null) {
            checkSpecifier(node, spec, tsNode.importKind === "type", "require");
          }
        }
      },
    };
  },
};
