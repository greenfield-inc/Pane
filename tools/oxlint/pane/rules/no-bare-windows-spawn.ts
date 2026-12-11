import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { TEST_FILE, leadingText, unwrap } from "./shared.ts";

/**
 * Windows looks for a program named without a folder (`git`, `gh`, `tar`) in the working folder
 * before the PATH, and Pane's working folders are repositories: a tracked `git.exe` would run in
 * place of the real one (AGENTS.md; #1731, #1897, #1996). `CommandRunner` and `CommandExecutor`
 * find the program on the PATH for every command they run. Code that starts a program itself
 * names it with `windowsProgramToStart`, `windowsSystemProgram` or `windowsCommandShell` from
 * main/src/utils/windowsProgram.ts, or passes a full path such as `process.execPath`.
 *
 * The rule reports `spawn`, `spawnSync`, `execFile` and `execFileSync` from `child_process`
 * (called by name, through the module, or through `promisify`) when the program is a string with
 * no `/` or `\`. A program held in a variable is not seen, and neither is one Windows does not
 * have (`ps`, `open`, `osascript`): Pane starts those only on macOS and Linux.
 */

type Node = ESTree.Node;

const MODULE = /^(?:node:)?child_process$/u;
const STARTERS = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);
// Programs that exist only on macOS or Linux, so a call that names one never runs on Windows.
const NOT_ON_WINDOWS = new Set([
  "dbus-send", "ditto", "du", "fc-list", "lsof", "open", "osascript", "plutil", "ps", "sh", "sudo", "sysctl", "system_profiler", "systemctl", "top",
  "uname", "which", "wslpath", "xclip",
]);

function staticKey(node: Node): string | undefined {
  if (node.type === "Identifier") return node.name;
  return node.type === "Literal" ? String(node.value) : undefined;
}

/** `require('child_process')` or `await import('child_process')`. */
function loadsModule(node: Node | null | undefined): boolean {
  if (!node) return false;
  const expression = unwrap(node.type === "AwaitExpression" ? node.argument : node);
  if (expression.type === "ImportExpression") return expression.source.type === "Literal" && MODULE.test(String(expression.source.value));
  if (expression.type !== "CallExpression" || expression.callee.type !== "Identifier" || expression.callee.name !== "require") return false;
  const [source] = expression.arguments;
  return source?.type === "Literal" && MODULE.test(String(source.value));
}

export const noBareWindowsSpawnRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow starting a program by bare name with child_process, which Windows resolves in the working folder first." },
    messages: {
      bare:
        "Windows would run a `{{program}}` file from the working folder (a repository) before the one on the PATH. Start it through `CommandRunner`/`CommandExecutor`, or name it with `windowsProgramToStart('{{program}}', { cwd })` from main/src/utils/windowsProgram.ts.",
    },
  },
  createOnce(context) {
    let skip = false;
    // Local names of the four starters (and of their promisified forms), and of the module itself.
    let starters = new Set<string>();
    let modules = new Set<string>();
    let promisified: Array<{ name: string; of: Node }> = [];
    let calls: ESTree.CallExpression[] = [];

    const isStarter = (node: Node): boolean => {
      const callee = unwrap(node);
      if (callee.type === "Identifier") return starters.has(callee.name);
      if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") return false;
      if (callee.object.type === "ThisExpression") return starters.has(callee.property.name);
      return callee.object.type === "Identifier" && modules.has(callee.object.name) && STARTERS.has(callee.property.name);
    };

    return {
      before() {
        skip = TEST_FILE.test(context.filename);
        starters = new Set();
        modules = new Set();
        promisified = [];
        calls = [];
      },
      ImportDeclaration(node) {
        if (skip || !MODULE.test(String(node.source.value))) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") modules.add(specifier.local.name);
          else if (STARTERS.has(staticKey(specifier.imported) ?? "")) starters.add(specifier.local.name);
        }
      },
      VariableDeclarator(node) {
        if (skip || !loadsModule(node.init)) return;
        if (node.id.type === "Identifier") modules.add(node.id.name);
        if (node.id.type !== "ObjectPattern") return;
        for (const property of node.id.properties) {
          if (property.type === "Property" && property.value.type === "Identifier" && STARTERS.has(staticKey(property.key) ?? "")) starters.add(property.value.name);
        }
      },
      CallExpression(node) {
        if (skip) return;
        calls.push(node);
        // `const execFileAsync = promisify(execFile)`, also as a class property.
        const callee = unwrap(node.callee);
        const name = callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" && callee.property.type === "Identifier" ? callee.property.name : "";
        const holder = node.parent;
        const [wrapped] = node.arguments;
        if (name !== "promisify" || !wrapped || !holder) return;
        const target = holder.type === "VariableDeclarator" ? holder.id : holder.type === "PropertyDefinition" ? holder.key : undefined;
        if (target?.type === "Identifier") promisified.push({ name: target.name, of: wrapped });
      },
      "Program:exit"() {
        for (const { name, of } of promisified) {
          if (isStarter(of)) starters.add(name);
        }
        if (starters.size === 0 && modules.size === 0) return;
        for (const call of calls) {
          if (!isStarter(call.callee)) continue;
          const [first] = call.arguments;
          if (!first) continue;
          const named = unwrap(first);
          // A template that goes on (`${folder}/bin/tool`) names more than its first words say.
          if (named.type === "TemplateLiteral" && named.expressions.length > 0) continue;
          const program = leadingText(named);
          if (!program || /[\\/]/u.test(program) || NOT_ON_WINDOWS.has(program)) continue;
          context.report({ node: first, messageId: "bare", data: { program } });
        }
      },
    };
  },
});
