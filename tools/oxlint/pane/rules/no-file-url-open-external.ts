import { defineRule } from "@oxlint/plugins";
import type { ESTree, Scope } from "@oxlint/plugins";

import { calledName, leadingText, unwrap } from "./shared.ts";

/**
 * `openExternal` opens only http, https and mailto links: `toExternalUrl`
 * (main/src/utils/externalUrl.ts) refuses every other scheme, `file:` included, so a button that
 * passes a `file:` URL opens nothing (#1911, #1806). The rule reads the first argument when it is
 * a string, a template, or a `const` holding one.
 */

const FILE_URL = /^file:/iu;

export const noFileUrlOpenExternalRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow passing a file: URL to openExternal, which opens only http, https and mailto links." },
    messages: {
      fileUrl:
        "`openExternal` opens only http, https and mailto links (`toExternalUrl` in main/src/utils/externalUrl.ts), so this `file:` URL opens nothing. Open a page with `openLocalPage`, or show the file with `app:showItemInFolder`.",
    },
  },
  createOnce(context) {
    /** The initializer of the `const` an identifier names, when it has one. */
    const constantValue = (identifier: ESTree.IdentifierReference): ESTree.Node | undefined => {
      for (let scope: Scope | null = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (!variable) continue;
        const declarator = variable.defs.length === 1 ? variable.defs[0]?.node : undefined;
        if (declarator?.type !== "VariableDeclarator" || declarator.parent?.type !== "VariableDeclaration" || declarator.parent.kind !== "const") return undefined;
        return declarator.init ?? undefined;
      }
      return undefined;
    };
    return {
      CallExpression(node) {
        if (calledName(node) !== "openExternal") return;
        const first = node.arguments[0];
        if (!first) return;
        const argument = unwrap(first);
        const text = leadingText(argument.type === "Identifier" ? constantValue(argument) : argument);
        if (text !== undefined && FILE_URL.test(text.trimStart())) context.report({ node, messageId: "fileUrl" });
      },
    };
  },
});
