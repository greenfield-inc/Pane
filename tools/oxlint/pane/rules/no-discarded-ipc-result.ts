import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { TEST_FILE, unwrap } from "./shared.ts";

/**
 * Main answers these calls `{ success: false, error }` as often as it rejects, and each runs
 * because the person pressed something. `void window.electronAPI.openExternal(url)` drops both
 * answers, so a refused link or a missing file looks like a dead button (#1806, #1926, #1928).
 * "A user action that fails shows an error" (CONTRIBUTING.md, How Pane reports errors).
 *
 * The rule reports the call when its promise is thrown away where it stands: under `void`, or as
 * a statement of its own. Awaiting it, returning it, passing it on and chaining `.then` or
 * `.catch` are all read as handling it.
 */

// `openExternal` and `openLocalPage` exist today; the rest are the names a file-opening method would take.
const FALLIBLE = new Set(["openExternal", "openLocalPage", "openLocalFile", "revealInFileManager", "showItemInFolder"]);

/** `<x>.electronAPI.<method>(...)` or `<x>.electronAPI?.<method>(...)` for a fallible method: its name. */
function fallibleMethod(node: ESTree.Node): string | undefined {
  const call = unwrap(node);
  if (call.type !== "CallExpression") return undefined;
  const callee = unwrap(call.callee);
  if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier" || !FALLIBLE.has(callee.property.name)) return undefined;
  const owner = unwrap(callee.object);
  const isApi = owner.type === "MemberExpression" && !owner.computed && owner.property.type === "Identifier" && owner.property.name === "electronAPI";
  return isApi ? callee.property.name : undefined;
}

export const noDiscardedIpcResultRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow throwing away the result of an IPC call a person triggered and that can fail." },
    messages: {
      discarded:
        "`{{method}}` answers `{ success: false, error }` or rejects when it fails, and this drops both, so the person sees nothing. Show the failure: `void reportActionFailure('<what failed>', window.electronAPI.{{method}}(...))` (frontend/src/stores/errorStore.ts).",
    },
  },
  createOnce(context) {
    let skip = false;
    const check = (node: ESTree.Node, call: ESTree.Node) => {
      if (skip) return;
      const method = fallibleMethod(call);
      if (method) context.report({ node, messageId: "discarded", data: { method } });
    };
    return {
      before() {
        skip = TEST_FILE.test(context.filename);
      },
      UnaryExpression(node) {
        if (node.operator === "void") check(node, node.argument);
      },
      ExpressionStatement(node) {
        check(node, node.expression);
      },
    };
  },
});
