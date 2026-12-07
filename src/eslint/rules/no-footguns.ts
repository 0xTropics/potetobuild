import path from "node:path";
import type { Rule } from "eslint";
import { compileGlobMatcher } from "../../core/glob.js";

export interface NoFootgunsOptions {
  rootDir?: string;
  banTimers?: boolean;
  banUseEffect?: boolean;
  allowTimersInFiles?: string[];
  allowUseEffectInFiles?: string[];
}

const TIMER_NAMES = new Set(["setTimeout", "setInterval", "requestAnimationFrame", "requestIdleCallback"]);
const GLOBAL_RECEIVERS = new Set(["globalThis", "window", "self", "global"]);

function getRelPath(filename: string, rootDir: string): string {
  if (!filename || filename === "<input>" || filename === "<text>") return "";
  if (path.isAbsolute(filename)) {
    return path.relative(rootDir, filename).replace(/\\/g, "/");
  }
  return filename.replace(/\\/g, "/").replace(/^\.\//, "");
}

function matchesAnyGlob(relPath: string, globs: string[]): boolean {
  if (!relPath || globs.length === 0) return false;
  return globs.some((g) => compileGlobMatcher(g)(relPath));
}

export const noFootgunsRule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow raw timer workarounds and optional nuanced hooks like useEffect in product code.",
    },
    schema: [
      {
        type: "object",
        properties: {
          rootDir: { type: "string" },
          banTimers: { type: "boolean" },
          banUseEffect: { type: "boolean" },
          allowTimersInFiles: { type: "array", items: { type: "string" } },
          allowUseEffectInFiles: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
  },

  create(context) {
    const opts = (context.options[0] as NoFootgunsOptions | undefined) ?? {};
    const rootDir = path.resolve(opts.rootDir ?? context.cwd);
    const relPath = getRelPath(context.filename, rootDir);

    const checkTimers = (opts.banTimers ?? true) && !matchesAnyGlob(relPath, opts.allowTimersInFiles ?? []);
    const checkUseEffect = (opts.banUseEffect ?? false) && !matchesAnyGlob(relPath, opts.allowUseEffectInFiles ?? []);

    if (!checkTimers && !checkUseEffect) {
      return {};
    }

    return {
      CallExpression(node) {
        let calledName: string | null = null;
        let isReactUseEffect = false;

        if (node.callee.type === "Identifier") {
          calledName = node.callee.name;
        } else if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.object.type === "Identifier" &&
          node.callee.property.type === "Identifier"
        ) {
          const obj = node.callee.object.name;
          const prop = node.callee.property.name;
          if (GLOBAL_RECEIVERS.has(obj) && TIMER_NAMES.has(prop)) {
            calledName = prop;
          } else if (obj === "React" && prop === "useEffect") {
            calledName = "useEffect";
            isReactUseEffect = true;
          }
        }

        if (!calledName) return;

        if (checkTimers && TIMER_NAMES.has(calledName) && !isReactUseEffect) {
          context.report({
            node,
            message:
              `Avoid raw '${calledName}' in product code; fix state or event ordering at the root cause, ` +
              `or move timing primitives into an allowlisted adapter.`,
          });
          return;
        }

        if (checkUseEffect && calledName === "useEffect") {
          context.report({
            node,
            message:
              "Avoid 'useEffect' in product code; derive values during render, run side effects in event handlers, " +
              "or isolate synchronization inside an allowlisted primitive.",
          });
        }
      },
    };
  },
};
