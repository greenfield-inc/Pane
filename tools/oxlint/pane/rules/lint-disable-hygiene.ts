import { defineRule } from "@oxlint/plugins";

/**
 * A lint suppression names what it turns off and says why, in the linter Pane runs.
 *
 * Oxlint is Pane's only linter, and it also obeys `eslint-disable` comments. Those name rules
 * the ESLint way (`react-hooks/exhaustive-deps`, `@typescript-eslint/no-require-imports`) and read
 * as if another linter were in charge, so the rule asks for `oxlint-disable` instead. A suppression
 * with no `-- <reason>` leaves the next reader to guess whether it is still needed.
 *
 * A suppression that names no rule is left to `unicorn/no-abusive-eslint-disable`: it turns off
 * every rule on its lines, this one included, and only that built-in rule still reports it.
 */

// `oxlint-disable`, `-line` and `-next-line`, and `enable`, as a whole comment's first word.
const DIRECTIVE = /^(eslint|oxlint)-(disable(?:-next-line|-line)?|enable)(?![\w-])\s*(.*)$/su;
// The `--` that starts the reason: on its own, with space or the comment's edge on each side.
const REASON_MARK = /(?:^|\s)--(?:\s|$)/u;

export const lintDisableHygieneRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require lint suppressions to be oxlint-disable comments that name a rule and give a reason.",
    },
    messages: {
      legacy:
        "Oxlint is Pane's linter (docs/lint/oxlint.md). Write `oxlint-{{kind}}` with the rule's Oxlint name (`react/exhaustive-deps`, `typescript/no-require-imports`, `eslint/no-console`), not `eslint-{{kind}}`.",
      noReason:
        "Say why this rule is off here: `oxlint-{{kind}} {{rules}} -- <reason>`.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const match = DIRECTIVE.exec(comment.value.trim());
          if (!match) continue;
          const [, linter, kind, rest] = match;
          if (linter === "eslint") {
            context.report({ loc: comment.loc, messageId: "legacy", data: { kind } });
            continue;
          }
          if (kind === "enable") continue;
          const mark = REASON_MARK.exec(rest);
          const rules = (mark ? rest.slice(0, mark.index) : rest).trim();
          const reason = mark ? rest.slice(mark.index + mark[0].length).trim() : "";
          if (rules && !reason) context.report({ loc: comment.loc, messageId: "noReason", data: { kind, rules } });
        }
      },
    };
  },
});
