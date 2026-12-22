import { defineRule } from "@oxlint/plugins";

import { TEST_FILE } from "./shared.ts";

/**
 * A failure that reaches a person or an agent says what happened and what to do next: main and
 * daemon handlers throw `PaneError(code, message, next)` (AGENTS.md; CONTRIBUTING.md, How Pane
 * reports errors). A bare `throw new Error('...')` crosses the boundary with no `code` for the
 * caller to branch on and no `next` step (#1987, #2002, #2003).
 *
 * `.oxlintrc.json` turns the rule on for the folders where every throw is already a `PaneError`.
 */
export const requirePaneErrorRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require PaneError, with a code and a next step, instead of a bare Error in boundary code." },
    messages: {
      bare:
        "Throw `new PaneError(code, message, next)` from shared/paneError.ts here: a bare `Error` reaches the person with no code and no next step (CONTRIBUTING.md, How Pane reports errors).",
    },
  },
  createOnce(context) {
    let skip = false;
    return {
      before() {
        skip = TEST_FILE.test(context.filename);
      },
      ThrowStatement(node) {
        if (skip) return;
        const thrown = node.argument;
        if ((thrown.type === "NewExpression" || thrown.type === "CallExpression") && thrown.callee.type === "Identifier" && thrown.callee.name === "Error") {
          context.report({ node: thrown, messageId: "bare" });
        }
      },
    };
  },
});
