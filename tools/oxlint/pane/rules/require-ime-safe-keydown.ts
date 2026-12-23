import { defineRule } from "@oxlint/plugins";
import type { ESTree, Scope } from "@oxlint/plugins";

import { TEST_FILE, unwrap, within } from "./shared.ts";

/**
 * Two ways a key handler sends a message while a person is still composing Japanese, Chinese or
 * Korean text (#1761, #1786):
 *
 * - React's key event has no `isComposing`: `event.isComposing` is `undefined`, so the check
 *   never holds. The browser's event, `event.nativeEvent`, has it.
 * - Safari ends the composition before the Enter that commits it, so that Enter arrives with
 *   `isComposing` false and `keyCode` 229. A check of `nativeEvent.isComposing` needs the
 *   `keyCode === 229` check beside it, which `isImeComposing` (frontend/src/utils/ime.ts) holds.
 *
 * A handler is React's when it is written in a JSX `onKey*` attribute, or its parameter is typed
 * `React.KeyboardEvent`, `KeyboardEvent<...>` or a `KeyboardEvent` imported from `react`. A
 * `KeyboardEvent` with no type argument and no such import is the browser's, and is left alone.
 */

type Node = ESTree.Node;
type FunctionNode = ESTree.ArrowFunctionExpression | ESTree.FunctionExpression | ESTree.FunctionDeclaration;

const KEY_ATTRIBUTE = /^onKey(?:Down|Up|Press)(?:Capture)?$/u;
const REACT_EVENT = /^(?:React)?KeyboardEvent$/u;
const REACT_HANDLER = /KeyboardEventHandler$/u;

function isFunction(node: Node | null | undefined): node is FunctionNode {
  return node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression" || node?.type === "FunctionDeclaration";
}

function memberNamed(node: Node, name: string): node is ESTree.MemberExpression {
  return node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier" && node.property.name === name;
}

export const requireImeSafeKeydownRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require key handlers to read composition from the browser's event, with the Safari keyCode 229 check." },
    messages: {
      synthetic:
        "React's key event has no `isComposing`, so this is always `undefined`. Use `isImeComposing({{name}})` from frontend/src/utils/ime.ts.",
      noKeyCode:
        "Safari sends the Enter that commits a composition with `isComposing` false and `keyCode` 229, so this check lets it through. Use `isImeComposing(event)` from frontend/src/utils/ime.ts, or check `keyCode === 229` beside it.",
    },
  },
  createOnce(context) {
    let skip = false;
    let nativeChecks: ESTree.MemberExpression[] = [];
    let keyCodeChecks: Node[] = [];

    /** Whether a type's name was imported from `react`. */
    const importedFromReact = (name: ESTree.Node): boolean => {
      if (name.type !== "Identifier") return false;
      for (let scope: Scope | null = context.sourceCode.getScope(name); scope; scope = scope.upper) {
        const variable = scope.set.get(name.name);
        if (variable) return variable.defs.some(definition => definition.type === "ImportBinding" && definition.parent?.type === "ImportDeclaration" && definition.parent.source.value === "react");
      }
      return false;
    };
    /** `React.KeyboardEvent`, `KeyboardEvent<T>`, or a `KeyboardEvent` (under any local name) imported from `react`. */
    const isReactKeyEventType = (annotation: Node | null | undefined): boolean => {
      const type = annotation?.type === "TSTypeAnnotation" ? annotation.typeAnnotation : annotation;
      if (type?.type !== "TSTypeReference") return false;
      const { typeName } = type;
      if (typeName.type === "TSQualifiedName") return typeName.right.name === "KeyboardEvent";
      if (typeName.type !== "Identifier") return false;
      if (importedFromReact(typeName)) return true;
      return REACT_EVENT.test(typeName.name) && Boolean(type.typeArguments);
    };
    /** Whether a function is written where React will call it with its own key event. */
    const isReactKeyHandler = (fn: FunctionNode): boolean => {
      const holder = fn.parent;
      if (holder?.type === "JSXExpressionContainer" && holder.parent?.type === "JSXAttribute") {
        const { name } = holder.parent;
        return name.type === "JSXIdentifier" && KEY_ATTRIBUTE.test(name.name);
      }
      if (holder?.type !== "VariableDeclarator" || holder.id.type !== "Identifier") return false;
      const type = holder.id.typeAnnotation?.typeAnnotation;
      if (type?.type !== "TSTypeReference") return false;
      const name = type.typeName.type === "TSQualifiedName" ? type.typeName.right.name : type.typeName.type === "Identifier" ? type.typeName.name : "";
      return REACT_HANDLER.test(name);
    };
    /** Whether an identifier is the first parameter of a React key handler. */
    const isReactKeyEvent = (identifier: ESTree.IdentifierReference): boolean => {
      for (let scope: Scope | null = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (!variable) continue;
        const definition = variable.defs[0];
        if (definition?.type !== "Parameter" || !isFunction(definition.node) || definition.node.params[0] !== definition.name) return false;
        if (definition.name.type !== "Identifier") return false;
        const annotation = definition.name.typeAnnotation;
        return annotation ? isReactKeyEventType(annotation) : isReactKeyHandler(definition.node);
      }
      return false;
    };

    return {
      before() {
        skip = TEST_FILE.test(context.filename);
        nativeChecks = [];
        keyCodeChecks = [];
      },
      MemberExpression(node) {
        if (skip || !memberNamed(node, "isComposing")) return;
        const owner = unwrap(node.object);
        if (memberNamed(owner, "nativeEvent")) nativeChecks.push(node);
        else if (owner.type === "Identifier" && isReactKeyEvent(owner)) context.report({ node, messageId: "synthetic", data: { name: owner.name } });
      },
      BinaryExpression(node) {
        if (skip || !["===", "==", "!==", "!="].includes(node.operator)) return;
        const sides = [unwrap(node.left), unwrap(node.right)];
        const reads = sides.some(side => memberNamed(side, "keyCode") || memberNamed(side, "which"));
        if (reads && sides.some(side => side.type === "Literal" && side.value === 229)) keyCodeChecks.push(node);
      },
      "Program:exit"(program) {
        for (const check of nativeChecks) {
          let handler: Node = program;
          for (let ancestor = check.parent; ancestor; ancestor = ancestor.parent) {
            if (isFunction(ancestor)) {
              handler = ancestor;
              break;
            }
          }
          if (!keyCodeChecks.some(keyCode => within(keyCode, handler))) context.report({ node: check, messageId: "noKeyCode" });
        }
      },
    };
  },
});
