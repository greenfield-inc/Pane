import type { ESTree } from "@oxlint/plugins";

type Node = ESTree.Node;

/** The expression under optional chaining, `!`, `as`, `satisfies` and parentheses. */
export function unwrap(node: Node): Node {
  let current = node;
  while (current.type === "ChainExpression" || current.type === "TSNonNullExpression" || current.type === "TSAsExpression" || current.type === "TSSatisfiesExpression" || current.type === "ParenthesizedExpression") {
    current = current.expression;
  }
  return current;
}

/** The name a call is made by: `name(...)` or `<x>.name(...)`. A name only known at run time is none. */
export function calledName(node: ESTree.CallExpression): string | undefined {
  const callee = unwrap(node.callee);
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") return callee.property.name;
  return undefined;
}

/** The text of a string literal, or of a template literal up to its first `${}`. */
export function leadingText(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  const expression = unwrap(node);
  if (expression.type === "Literal") return /^["']/u.test(expression.raw ?? "") ? String(expression.value) : undefined;
  if (expression.type === "TemplateLiteral") return expression.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

/** Whether `inner` lies inside `outer`. */
export function within(inner: Node, outer: Node): boolean {
  return inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1];
}

/** Test files, by name: `x.test.ts`, `x.spec.tsx`, or anything under `__tests__`. */
export const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|[/\\])__tests__[/\\]/u;
