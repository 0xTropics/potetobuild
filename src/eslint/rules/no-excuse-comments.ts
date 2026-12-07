import type { Rule } from "eslint";
import {
  ALWAYS_EXCUSE_RE,
  NON_JSDOC_EXCUSE_RE,
  hasValidConstraintTag,
  isJsDocComment,
  isSuppressionComment,
  isSuppressionJustified,
  suppressionErrorMessage,
} from "../../core/comments.js";

export interface NoExcuseCommentsOptions {
  strict?: boolean;
  requireConstraintTag?: boolean;
}

/**
 * ESLint rule banning excuse comments and unjustified suppressions.
 * Note: Bare all-rule or self-targeting suppressions prevent ESLint from running this rule
 * in-process and are enforced out-of-band by `findUnjustifiedSuppressions` / `checkRepoStructure`.
 */
export const noExcuseCommentsRule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "Ban rationalization comments and unconstrained lint/type suppressions; encode constraints in code.",
    },
    schema: [
      {
        type: "object",
        properties: {
          strict: { type: "boolean" },
          requireConstraintTag: { type: "boolean" },
        },
        additionalProperties: false,
      },
    ],
  },

  create(context) {
    const opts = (context.options[0] as NoExcuseCommentsOptions | undefined) ?? {};
    const strict = opts.strict ?? false;
    const requireConstraintTag = opts.requireConstraintTag ?? false;
    const sourceCode = context.sourceCode;

    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const text = comment.value;
          const isJsDoc = isJsDocComment(comment.type, text);

          if (isSuppressionComment(text, comment.type === "Block")) {
            if (!isSuppressionJustified(text, requireConstraintTag)) {
              context.report({
                loc: comment.loc ?? { line: 1, column: 0 },
                message: suppressionErrorMessage(requireConstraintTag),
              });
            }
            continue;
          }

          if (ALWAYS_EXCUSE_RE.test(text) || (!isJsDoc && NON_JSDOC_EXCUSE_RE.test(text))) {
            context.report({
              loc: comment.loc ?? { line: 1, column: 0 },
              message:
                "Remove rationalization or workaround comment; fix the root cause or encode the rule in a deterministic check.",
            });
            continue;
          }

          if (strict) {
            const allowed = isJsDoc || hasValidConstraintTag(text);
            if (!allowed) {
              context.report({
                loc: comment.loc ?? { line: 1, column: 0 },
                message:
                  "Comments are disallowed in strict mode unless they are JSDoc docstrings or '@constraint:' declarations.",
              });
            }
          }
        }
      },
    };
  },
};
