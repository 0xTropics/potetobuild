import type { Rule } from "eslint";

export interface NoExcuseCommentsOptions {
  strict?: boolean;
}

const EXCUSE_PATTERNS = [
  "\\b(?:" +
    [
      "TODO",
      "FIXME",
      "HACK",
      "XXX",
      "workaround",
      "quick\\s*fix",
      "for\\s+now",
      "temporary",
      "in\\s+case\\s+it",
      "larger\\s+change",
      "hacky",
      "don'?t\\s+touch",
    ].join("|") +
    ")\\b",
];

const EXCUSE_RE = new RegExp(EXCUSE_PATTERNS[0]!, "i");
const SUPPRESSION_RE = /\b(?:eslint-disable(?:-next-line|-line)?|@ts-ignore|@ts-nocheck|@ts-expect-error)\b/i;
const CONSTRAINT_MARKER_RE = /@constraint:/i;

function isJsDocComment(type: string, value: string): boolean {
  return type === "Block" && value.startsWith("*") && value.trim() !== "*";
}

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
        },
        additionalProperties: false,
      },
    ],
  },

  create(context) {
    const opts = (context.options[0] as NoExcuseCommentsOptions | undefined) ?? {};
    const strict = opts.strict ?? false;
    const sourceCode = context.sourceCode;

    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const text = comment.value;

          if (SUPPRESSION_RE.test(text) && !CONSTRAINT_MARKER_RE.test(text)) {
            context.report({
              loc: comment.loc ?? { line: 1, column: 0 },
              message:
                "Suppressions (eslint-disable / @ts-*) require an explicit '-- @constraint: <reason>' justification; " +
                "fix the root cause instead.",
            });
            continue;
          }

          if (EXCUSE_RE.test(text)) {
            context.report({
              loc: comment.loc ?? { line: 1, column: 0 },
              message:
                "Remove rationalization or workaround comment; fix the root cause or encode the rule in a deterministic check.",
            });
            continue;
          }

          if (strict) {
            const allowed = isJsDocComment(comment.type, text) || CONSTRAINT_MARKER_RE.test(text);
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
