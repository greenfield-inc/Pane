import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { calledName, within } from "./shared.ts";

/**
 * `existsSync` follows symbolic links and answers false for a link whose target is missing.
 * `if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw ...` therefore never
 * reaches `lstatSync` for a dangling link, and the write that follows creates the link's target,
 * outside the folder the guard was for (#1694, #1698, #1700, #1713, #1750, #1762, #1905).
 * `lstatSync` already says whether anything is there: call it alone and treat `ENOENT` as absent.
 *
 * The rule reports `lstatSync(p)` when `existsSync(p)`, with the same argument text, is in the
 * same `&&`/`||`/`?:` expression or is the test of the `if` that holds it. An earlier
 * `if (!existsSync(p)) return;` is not reported: there a dangling link is refused as missing.
 */

type Call = ESTree.CallExpression;

export const noSymlinkFollowingGuardRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow guarding lstatSync with existsSync on the same path, which skips dangling symbolic links." },
    messages: {
      guarded:
        "`existsSync` follows symbolic links, so it is false for a dangling link and this `lstatSync({{path}})` never sees it. Call `lstatSync` alone and treat `ENOENT` as absent.",
    },
  },
  createOnce(context) {
    let exists: Call[] = [];
    let lstats: Call[] = [];
    const pathText = (call: Call): string | undefined => (call.arguments[0] ? context.sourceCode.getText(call.arguments[0]) : undefined);
    /** The part of an ancestor in which an `existsSync` guards this `lstatSync`. */
    const guardOf = (ancestor: ESTree.Node, lstat: Call): ESTree.Node | undefined => {
      if (ancestor.type === "LogicalExpression") return ancestor;
      if (ancestor.type === "IfStatement" || ancestor.type === "ConditionalExpression") return within(lstat, ancestor.alternate ?? ancestor.test) ? undefined : ancestor.test;
      return undefined;
    };
    return {
      before() {
        exists = [];
        lstats = [];
      },
      CallExpression(node) {
        const name = calledName(node);
        if (name === "existsSync") exists.push(node);
        else if (name === "lstatSync") lstats.push(node);
      },
      "Program:exit"() {
        if (exists.length === 0) return;
        for (const lstat of lstats) {
          const path = pathText(lstat);
          if (path === undefined) continue;
          const sameFile = exists.filter(call => pathText(call) === path);
          for (let ancestor = lstat.parent; ancestor && sameFile.length > 0; ancestor = ancestor.parent) {
            const guard = guardOf(ancestor, lstat);
            if (guard && sameFile.some(call => within(call, guard))) {
              context.report({ node: lstat, messageId: "guarded", data: { path } });
              break;
            }
          }
        }
      },
    };
  },
});
