import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { TEST_FILE, leadingText, unwrap, within } from "./shared.ts";

/**
 * Outbound network calls and timeout guards that silently hang or leak timers:
 * 1. `fetch(...)` / `net.fetch(...)` with no `signal` option in its init object (skipping local
 *    `data:` / `pane-preview:` URLs and helper wrappers that forward an opaque `init` variable or spread).
 * 2. Zero-argument `request.destroy()` inside a `'timeout'` event listener — in Node.js, calling
 *    `ClientRequest.destroy()` without an `Error` does not emit `'error'`, hanging promises that wait on it.
 * 3. Inline un-cleared `new Promise(..., () => setTimeout(...))` inside `Promise.race([...])`, which
 *    leaks active timers (and retained closures) when the raced promise settles first.
 */

type Call = ESTree.CallExpression;
type Node = ESTree.Node;

const FETCH_HOSTS = new Set(["globalThis", "window", "net"]);
const EVENT_LISTENERS = new Set(["on", "once", "addListener"]);
const LOCAL_URL_SCHEME = /^(?:data:|pane-preview:)/iu;
const LOCAL_DATA_URL_IDENT = /^dataUrl$/iu;

function isFetchCall(node: Call): boolean {
  const callee = unwrap(node.callee);
  if (callee.type === "Identifier") return callee.name === "fetch";
  if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" && callee.property.name === "fetch") {
    const obj = unwrap(callee.object);
    return obj.type === "Identifier" && FETCH_HOSTS.has(obj.name);
  }
  if (callee.type === "LogicalExpression") {
    const left = unwrap(callee.left);
    const right = unwrap(callee.right);
    return (left.type === "Identifier" && left.name === "fetch") || (right.type === "Identifier" && right.name === "fetch");
  }
  if (callee.type === "ConditionalExpression") {
    const cons = unwrap(callee.consequent);
    const alt = unwrap(callee.alternate);
    return (cons.type === "Identifier" && cons.name === "fetch") || (alt.type === "Identifier" && alt.name === "fetch");
  }
  return false;
}

function isLocalUrl(arg: Node | undefined): boolean {
  if (!arg) return false;
  const unwrapped = unwrap(arg);
  if (unwrapped.type === "Identifier" && LOCAL_DATA_URL_IDENT.test(unwrapped.name)) return true;
  const text = leadingText(unwrapped);
  return text !== undefined && LOCAL_URL_SCHEME.test(text);
}

function initMissingSignal(initArg: Node | undefined): boolean {
  if (!initArg) return true;
  const init = unwrap(initArg);
  if (init.type === "Identifier" && init.name === "undefined") return true;
  if (init.type === "Literal" && init.value == null) return true;
  if (init.type !== "ObjectExpression") return false;
  for (const prop of init.properties) {
    if (prop.type === "SpreadElement") return false;
    if (prop.type === "Property" && !prop.computed && prop.key.type === "Identifier" && prop.key.name === "signal") {
      return false;
    }
    if (prop.type === "Property" && prop.key.type === "Literal" && String(prop.key.value) === "signal") {
      return false;
    }
  }
  return true;
}

function isInsideTimeoutListener(node: Call): boolean {
  let current: Node | null | undefined = node.parent;
  while (current) {
    if (current.type === "ArrowFunctionExpression" || current.type === "FunctionExpression") {
      const parent = current.parent;
      if (parent?.type === "CallExpression") {
        const callee = unwrap(parent.callee);
        if (
          callee.type === "MemberExpression"
          && !callee.computed
          && callee.property.type === "Identifier"
          && EVENT_LISTENERS.has(callee.property.name)
          && parent.arguments.length >= 2
          && parent.arguments[1] === current
        ) {
          const eventArg = unwrap(parent.arguments[0]);
          if (eventArg.type === "Literal" && eventArg.value === "timeout") {
            return true;
          }
        }
      }
    }
    current = current.parent;
  }
  return false;
}

function isBareDestroyOnTimeout(node: Call): boolean {
  if (node.arguments.length > 0) return false;
  const callee = unwrap(node.callee);
  if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") return false;
  if (callee.property.name !== "destroy") return false;
  return isInsideTimeoutListener(node);
}

function isPromiseRaceCall(node: Call): boolean {
  const callee = unwrap(node.callee);
  return (
    callee.type === "MemberExpression"
    && !callee.computed
    && callee.object.type === "Identifier"
    && callee.object.name === "Promise"
    && callee.property.type === "Identifier"
    && callee.property.name === "race"
  );
}

function isNamedTimerCall(node: Call, name: "setTimeout" | "clearTimeout"): boolean {
  const callee = unwrap(node.callee);
  if (callee.type === "Identifier") return callee.name === name;
  return (
    callee.type === "MemberExpression"
    && !callee.computed
    && callee.property.type === "Identifier"
    && callee.property.name === name
  );
}

function isStoredInOuterVariable(timeoutCall: Call): boolean {
  let cur: Node | null | undefined = timeoutCall.parent;
  while (cur && cur.type === "MemberExpression") {
    const parent: Node | null | undefined = cur.parent;
    if (parent?.type === "CallExpression" && parent.callee === cur) {
      cur = parent.parent;
    } else {
      break;
    }
  }
  return cur?.type === "AssignmentExpression";
}

function hasClearTimeoutInEnclosingScope(race: Call, clearTimeouts: Call[]): boolean {
  if (clearTimeouts.length === 0) return false;
  let cur: Node | null | undefined = race.parent;
  while (cur) {
    if (cur.type === "FunctionDeclaration" || cur.type === "FunctionExpression" || cur.type === "ArrowFunctionExpression" || cur.type === "Program") {
      if (clearTimeouts.some(call => within(call, cur!))) return true;
    }
    cur = cur.parent;
  }
  return false;
}

export const requireOutboundTimeoutRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Require bounded timeouts on outbound fetch calls, Error arguments on timeout destroy(), and cleared timers in Promise.race.",
    },
    messages: {
      missingFetchSignal:
        "Outbound `fetch` must pass a `signal` (for example `AbortSignal.timeout(15_000)` or a linked `AbortController` signal) so a stalled peer cannot hang indefinitely.",
      bareDestroyOnTimeout:
        "Pass an `Error` to `destroy(new Error('...'))` inside a `'timeout'` handler; zero-argument `destroy()` does not emit `'error'` in Node.js and can hang promises waiting on it.",
      unclearedRaceTimeout:
        "Inline `new Promise(..., () => setTimeout(...))` inside `Promise.race` leaks its timer when the raced promise settles first. Use `withTimeout`/`withTimeoutFallback` (from main/src/utils/withTimeout.ts) or clear the timer in `finally`.",
    },
  },
  createOnce(context) {
    let skip = false;
    let races: Call[] = [];
    let setTimeouts: Call[] = [];
    let clearTimeouts: Call[] = [];

    return {
      before() {
        skip = TEST_FILE.test(context.filename);
        races = [];
        setTimeouts = [];
        clearTimeouts = [];
      },
      CallExpression(node) {
        if (skip) return;

        if (isFetchCall(node)) {
          const [urlArg, initArg] = node.arguments;
          if (!isLocalUrl(urlArg) && initMissingSignal(initArg)) {
            context.report({ node, messageId: "missingFetchSignal" });
          }
          return;
        }

        if (isBareDestroyOnTimeout(node)) {
          context.report({ node, messageId: "bareDestroyOnTimeout" });
          return;
        }

        if (isPromiseRaceCall(node)) {
          races.push(node);
          return;
        }

        if (isNamedTimerCall(node, "setTimeout")) {
          setTimeouts.push(node);
        } else if (isNamedTimerCall(node, "clearTimeout")) {
          clearTimeouts.push(node);
        }
      },
      "Program:exit"() {
        if (skip || races.length === 0 || setTimeouts.length === 0) return;
        for (const race of races) {
          const [firstArg] = race.arguments;
          if (!firstArg) continue;
          const arrayExpr = unwrap(firstArg);
          if (arrayExpr.type !== "ArrayExpression") continue;
          const hasClear = hasClearTimeoutInEnclosingScope(race, clearTimeouts);
          for (const element of arrayExpr.elements) {
            if (!element) continue;
            const expr = unwrap(element);
            if (expr.type !== "NewExpression") continue;
            const ctor = unwrap(expr.callee);
            if (ctor.type !== "Identifier" || ctor.name !== "Promise") continue;
            const [executor] = expr.arguments;
            if (!executor || (executor.type !== "ArrowFunctionExpression" && executor.type !== "FunctionExpression")) continue;
            const inlineTimeouts = setTimeouts.filter(call => within(call, executor.body));
            if (inlineTimeouts.some(call => !isStoredInOuterVariable(call) || !hasClear)) {
              context.report({ node: expr, messageId: "unclearedRaceTimeout" });
            }
          }
        }
      },
    };
  },
});
