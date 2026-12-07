import type { ESLint, Linter } from "eslint";
import type { BoundaryRule } from "../core/boundaries.js";
import { noCrossBoundaryImportsRule } from "./rules/no-cross-boundary-imports.js";
import { noExcuseCommentsRule } from "./rules/no-excuse-comments.js";
import { noFootgunsRule } from "./rules/no-footguns.js";

export interface PotetoBuildEslintOptions {
  rootDir?: string;
  files?: string[];
  ignores?: string[];
  boundaries?: BoundaryRule[];
  banTimers?: boolean;
  banUseEffect?: boolean;
  allowTimersInFiles?: string[];
  allowUseEffectInFiles?: string[];
  strictComments?: boolean;
  requireConstraintTag?: boolean;
}

export const potetobuildPlugin: ESLint.Plugin = {
  meta: {
    name: "potetobuild",
    version: "0.1.0",
  },
  rules: {
    "no-cross-boundary-imports": noCrossBoundaryImportsRule,
    "no-footguns": noFootgunsRule,
    "no-excuse-comments": noExcuseCommentsRule,
  },
};

/**
 * Create an ESLint 9 flat-config array enabling potetobuild boundary, footgun, and comment rules.
 */
export function createPotetoBuildConfig(options: PotetoBuildEslintOptions = {}): Linter.Config[] {
  const {
    rootDir,
    files = ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    ignores = ["**/dist/**", "**/.next/**", "**/node_modules/**", "**/coverage/**"],
    boundaries,
    banTimers = true,
    banUseEffect = false,
    allowTimersInFiles = [],
    allowUseEffectInFiles = [],
    strictComments = false,
    requireConstraintTag = false,
  } = options;

  const boundaryOpts = {
    ...(rootDir ? { rootDir } : {}),
    ...(boundaries ? { rules: boundaries } : {}),
  };

  const footgunOpts = {
    ...(rootDir ? { rootDir } : {}),
    banTimers,
    banUseEffect,
    allowTimersInFiles,
    allowUseEffectInFiles,
  };

  return [
    {
      ignores,
    },
    {
      name: "potetobuild/rules",
      files,
      plugins: {
        potetobuild: potetobuildPlugin,
      },
      rules: {
        "potetobuild/no-cross-boundary-imports": ["error", boundaryOpts],
        "potetobuild/no-footguns": ["error", footgunOpts],
        "potetobuild/no-excuse-comments": ["error", { strict: strictComments, requireConstraintTag }],
      },
    },
  ];
}
