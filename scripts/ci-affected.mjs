#!/usr/bin/env node
// Pull request lane selection for Code Quality, and the guard that checks it.
//
//   node scripts/ci-affected.mjs manifest   (in Detect changed areas) checks
//     the lane map, runs the reference guard over the whole tree, then prints
//     `skip=<json>` for $GITHUB_OUTPUT: the jobs this run may skip, each with
//     its reason. CI result (scripts/ci-gate.mjs) allows only those skips.
//   node scripts/ci-affected.mjs guard      runs only the map check and the
//     reference guard (pnpm check:fast runs it before a push).
//
// A lane is a set of Code Quality jobs plus the paths its tests can reach. A
// pull request skips a lane only when every changed path (old and new side
// of renames and deletes) is inside another lane's inputs or in LANE_FREE.
// Everything else runs every lane: a path no entry names (root config, the
// lockfile, patches, workflows, shared scripts), an empty diff, an unreadable
// base, every release, and every event other than a normal pull_request.
//
// The guard keeps the map honest. It scans each lane's inputs for paths
// into the rest of the repository, and fails when one lands in another
// lane's inputs or in LANE_FREE but outside this lane. (A path no entry names
// is fine to read: a change to it runs every lane.) It reads past comments
// and regex literals, and sees:
//   - string literals that start with ./ or ../, from the file's folder and
//     from its workspace folder (the repository root for tests/ and scripts/);
//   - string literals that start with a top-level folder (`contracts/x`);
//   - join(), resolve(), new URL(), templates (`${__dirname}/../x`) and
//     concatenation (`__dirname + '/../x'`) built on the file's location, and
//     names bound to it (`join(__dirname, '..')`, `dirname(dirname(__dirname))`,
//     `fileURLToPath(new URL('..', import.meta.url))`);
//   - a climb followed by a computed part, any other use of such a name, and a
//     template literal that never closes, which fail as unverifiable.
// It misses a path built entirely from variables, function results or
// environment values, a location passed through a function or object first,
// a file a spawned program opens by itself, and a read a wrong NOT_READ entry
// excuses. Only a full run on main or the merge queue catches those.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EXPECTED_JOBS, SKIPPABLE_JOBS, workflowJobIds } from './ci-gate.mjs';
import { LANES as TEST_LANES, TEST_FILE_PATTERNS } from './ci-test-inventory.mjs';

// Each lane: the Code Quality jobs it is, and every path their tests read.
// An entry ending in / is a folder; anything else is one file. Shared scripts
// deliberately stay unmapped, so changing any one runs every lane.
const MAIN = [
  'main/', 'shared/',
  // Imported or read by main's tests, including its frontend shortcut scan.
  'packages/runpane/src/', 'packages/runpane-py/src/runpane/telemetry.py', 'frontend/src/',
  'packages/runpane/package.json', 'contracts/runpane/', 'claude-plugin/',
  'frontend/index.html', 'frontend/remote.html', 'docs/approval-page.html', 'tests/fixtures/notifySnapshot.ts',
];
const RENDERER = [
  'frontend/', 'shared/', 'tests/', 'playwright.shared.ts',
  'playwright.agent-chat.config.ts', 'playwright.ci.minimal.config.ts', 'playwright.ci.webgl.config.ts',
  'packages/runpane/src/generated/contract.ts',
  // Browser specs import these main-process modules directly.
  'main/src/services/chatTabs/testing/scriptedAgent.mjs',
  'main/src/services/notify/summaryPage.ts', 'main/src/services/notify/cardCheck.ts', 'main/src/services/notify/approvalPageStyle.ts',
  'main/src/services/pageAssets/inline.ts', 'main/src/services/pageAssets/css.ts',
  'main/src/services/pageAssets/resize.ts', 'main/src/services/pageAssets/safeRead.ts', 'main/src/services/pageAssets/theme.ts',
  'main/src/services/browser/pageDriver.ts', 'main/src/services/browser/pageVerbs.ts',
  'main/src/services/browser/loginScript.ts', 'main/src/services/browser/pageScript.ts', 'main/src/services/browser/pageZoom.ts',
  'main/src/services/debuggerLifetime.ts',
  'main/src/database/fileVersions.ts', 'main/src/services/textFiles/',
  'main/src/utils/binaryFile.ts', 'main/src/utils/pathResolver.ts', 'main/src/utils/windowsProgram.ts', 'main/src/utils/wslUtils.ts',
  // phone-terminal-page.spec.ts opens the phone app's terminal page.
  'native/src/features/terminal/bridge.ts', 'native/src/features/terminal/terminalHtml.generated.ts',
];
// `runpane build` bundles every docs page (packages/runpane/scripts/build-docs-index.js).
const RUNPANE = [
  'packages/runpane/', 'packages/runpane-py/', 'contracts/runpane/', 'docs/',
  'shared/types/generatedRunpaneContract.ts', 'shared/types/generatedAgents.ts',
  'main/package.json', 'main/src/daemon/__fixtures__/remote-daemon-start-v2.4.30.sh',
];
const RELAY = ['relay/', 'direct/'];
const ELECTRON_CONFIGS = [
  'playwright.chat-tabs.config.ts', 'playwright.session-switch.config.ts', 'playwright.remote-switch.config.ts',
];

export const LANES = {
  main: { jobs: ['main-tests', 'cross-os-main-tests'], inputs: MAIN },
  renderer: { jobs: ['functional-smoke-browser', 'functional-smoke-webgl', 'renderer-selection', 'pwa-build'], inputs: RENDERER },
  // Builds main (and runpane's docs index), then runs all four Electron suites.
  electron: { jobs: ['functional-smoke-electron'], inputs: [...MAIN, ...RENDERER, ...RUNPANE, ...ELECTRON_CONFIGS] },
  runpane: { jobs: ['runpane-wrapper-tests'], inputs: RUNPANE },
  'relay-rust': { jobs: ['relay-rust'], inputs: RELAY },
  // Main's relay suite against built relay and pane-direct binaries, then runpane relay.
  'relay-tests': { jobs: ['relay-tests'], inputs: [...RELAY, ...MAIN, ...RUNPANE] },
};

// Paths only the always-run jobs read. Quality Checks covers native, glasses
// and pane-cloud-contract; the other entries are docs, tools or output.
export const LANE_FREE = [
  'native/', 'glasses/', 'packages/pane-cloud-contract/', 'tools/',
  'screenshots/', 'images/', 'README.md', 'CONTRIBUTING.md', 'RUNBOOK.md', 'SECURITY.md',
];

// pnpm --filter names in quality.yml and the folder each one builds or tests.
const FILTERS = { main: 'main/', frontend: 'frontend/', runpane: 'packages/runpane/' };

// Paths the guard finds that a lane's tests do not read, each with why.
const CONTRACT_DOC_LINKS = [
  'docs/SELF_HOSTED_RELAY.md', 'docs/PANE_MCP.md', 'docs/approval-page.html', 'docs/DEVICES.md',
  'docs/BROWSER_AGENTS.md', 'docs/plan.html', 'docs/RELEASE.md', 'docs/TODOS.md', 'docs/OPEN_IN_PANE_LINKS.md',
  'docs/RUNPANE_CLI_CONTRACT.md', 'docs/RUNPANE_BUNDLED_CLI.md',
];
const NOT_READ = [
  ...['shared/types/generatedRunpaneContract.ts', 'contracts/runpane/contract.json', 'packages/runpane/src/generated/contract.ts'].flatMap((file) => CONTRACT_DOC_LINKS.map((target) => ({
    file, target, why: 'the contract names this page as a link for readers; no code opens it',
  }))),
  { file: 'main/src/services/fileSearch.test.ts', target: 'docs', why: "an expected folder inside the test's own scratch repository" },
  { file: 'main/src/services/skillCacheManager.test.ts', target: '.', why: 'the checkout root is used only to redact its name from generated text' },
  { file: 'main/src/services/agentMessages/replyRule.test.ts', target: '.', why: 'repo is joined only to the three literal files above; each target is declared and scanned' },
  { file: 'main/src/services/__tests__/worktreeFileSyncService.test.ts', target: 'packages', why: 'workspace folders in a mocked project; no file is opened' },
  { file: 'main/src/utils/consoleWindowGuard.test.ts', target: '.', why: 'ROOTS above limits dynamic reads to main/src and packages/runpane/src, both declared and scanned' },
  { file: 'packages/runpane/package.json', target: 'packages/runpane', why: "the npm manifest's repository.directory field" },
  { file: 'frontend/src/components/chatTab/composerMentions.test.ts', target: 'native/src', why: 'a file-reference formatting fixture; no file is opened' },
  { file: 'frontend/src/controller/sharedController.test.ts', target: 'docs/CONTROLLERS.md', lanes: ['main', 'renderer'], why: 'only the always-run frontend Vitest suite reads this document' },
  { file: 'tests/chat-mentions.spec.ts', target: 'docs', why: 'an expected folder in mocked file-search results' },
  { file: 'tests/chat-mentions.spec.ts', target: 'main', why: 'an expected folder in mocked file-search results' },
  { file: 'tests/chat-mentions.spec.ts', target: 'native', why: 'an expected folder in mocked file-search results' },
  ...['native/src/features/chatTab/ChatTabComposer.tsx', 'native/src/features/chatTab/chatComposer.ts', 'native/src/features/composer'].map((target) => ({
    file: 'tests/fixtures/chat-tab-composer.tsx', target, why: 'a path in mocked file-search results; no file is opened',
  })),
  { file: 'tests/remote-pwa-explorer.spec.ts', target: 'docs', why: "a folder in the mocked host's file list" },
  { file: 'tests/theme-screenshots.spec.ts', target: 'screenshots/themes/batch', why: 'writes screenshots there and reads none' },
  ...[
    ['tests/agent-messages.spec.ts', 'packages/runpane/src/boundaryDecoder.ts'],
    ['tests/agent-messages.spec.ts', 'packages/runpane/src/daemonClient.ts'],
    ['tests/session-snapshots.spec.ts', 'main/src/daemon/socketPath.ts'],
    ['tests/session-snapshots.spec.ts', 'main/src/daemon/socketFraming.ts'],
  ].map(([file, target]) => ({ file, target, lanes: ['renderer'], why: 'an Electron-only spec; the Electron lane declares this import' })),
  ...['main/build-runpane.js', 'main/build-runpane-cli.js'].flatMap((file) => ['packages/runpane', 'packages/runpane/package.json', 'packages/runpane/scripts/build-docs-index.js'].map((target) => ({
    file, target, lanes: ['main'], why: "main's build step; its unit tests never run it (build lanes list all of packages/runpane/)",
  }))),
];

const SCANNED = /\.(?:[cm]?[jt]sx?|json|rs|toml|py|sh|ya?ml|html)$/;
const HASH_COMMENTS = /\.(?:toml|py|sh|ya?ml)$/;

// After these, a `/` starts a regex literal rather than a division.
const BEFORE_REGEX = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const KEYWORD_BEFORE_REGEX = /^(?:return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await)$/;

/**
 * String literals in source text, outside comments and regex literals, with
 * their line. Template literals keep their text with each ${} as ^@, and
 * the code of each ${}. `unterminated` is the line of a template literal that
 * never closes, after which nothing in the file can be read.
 */
function stringLiterals(text, { hashComments = false } = {}) {
  const literals = [];
  const comments = [];
  let unterminated = null;
  let line = 1;
  let i = 0;
  let previous = '';
  let word = '';
  let lastWord = '';
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '\n') { line += 1; i += 1; continue; }
    if ((hashComments && ch === '#') || (!hashComments && ch === '/' && text[i + 1] === '/')) {
      const start = i;
      while (i < n && text[i] !== '\n') i += 1;
      comments.push([start, i]);
      continue;
    }
    if (!hashComments && ch === '/' && text[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { if (text[i] === '\n') line += 1; i += 1; }
      i += 2;
      comments.push([start, i]);
      continue;
    }
    if (!hashComments && ch === '/' && (BEFORE_REGEX.has(previous) || (word === '' && KEYWORD_BEFORE_REGEX.test(lastWord) && previous === lastWord.at(-1)))) {
      const regexStart = i;
      let j = i + 1;
      let inClass = false;
      while (j < n && text[j] !== '\n') {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '[') inClass = true;
        else if (text[j] === ']') inClass = false;
        else if (text[j] === '/' && !inClass) break;
        j += 1;
      }
      if (j < n && text[j] === '/') {
        i = j + 1;
        while (i < n && /[a-z]/.test(text[i])) i += 1;
        comments.push([regexStart, i]);
        previous = 'x';
        word = '';
        continue;
      }
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const start = i;
      const startLine = line;
      let value = '';
      let dynamic = false;
      const expressions = [];
      i += 1;
      while (i < n && text[i] !== ch) {
        if (text[i] === '\\') { value += text[i + 1] ?? ''; i += 2; continue; }
        if (text[i] === '\n') {
          line += 1;
          if (ch !== '`') break;
        }
        if (ch === '`' && text[i] === '$' && text[i + 1] === '{') {
          dynamic = true;
          i += 2;
          const exprStart = i;
          const exprEnd = interpolationEnd(text, exprStart);
          const expression = text.slice(exprStart, exprEnd);
          expressions.push(expression);
          line += expression.split('\n').length - 1;
          i = Math.min(n, exprEnd + 1);
          value += '^@';
          continue;
        }
        value += text[i];
        i += 1;
      }
      if (ch === '`' && i >= n) unterminated = startLine;
      i += 1;
      literals.push({ value, dynamic, expressions, line: startLine, start, end: i });
      previous = 'x';
      word = '';
      continue;
    }
    if (/[\w$]/.test(ch)) word += ch;
    else if (!/\s/.test(ch)) { if (word) lastWord = word; word = ''; }
    else if (word) { lastWord = word; word = ''; }
    if (!/\s/.test(ch)) previous = ch;
    i += 1;
  }
  return { literals, comments, unterminated };
}

/** Index just past a quoted string, including nested template expressions. */
function quotedStringEnd(text, start) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '\\') { i += 2; continue; }
    if (text[i] === quote) return i + 1;
    if (quote === '`' && text[i] === '$' && text[i + 1] === '{') {
      i = Math.min(text.length, interpolationEnd(text, i + 2) + 1);
      continue;
    }
    i += 1;
  }
  return i;
}

/** Index of a regex literal's last flag, or its opening slash when unterminated. */
function regexLiteralEnd(text, start) {
  let inClass = false;
  let i = start + 1;
  while (i < text.length && text[i] !== '\n') {
    if (text[i] === '\\') { i += 2; continue; }
    if (text[i] === '[') inClass = true;
    else if (text[i] === ']') inClass = false;
    else if (text[i] === '/' && !inClass) {
      i += 1;
      while (i < text.length && /[a-z]/.test(text[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return start;
}

/** Index of the } closing the ${ at start - 2, ignoring strings/comments/regexes. */
function interpolationEnd(text, start) {
  let depth = 1;
  let previous = '';
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      i = i === -1 ? text.length : i + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = quotedStringEnd(text, i);
      previous = 'x';
      continue;
    }
    if (ch === '/' && BEFORE_REGEX.has(previous)) {
      const end = regexLiteralEnd(text, i);
      if (end !== i) { i = end; previous = 'x'; continue; }
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
    if (!/\s/.test(ch)) previous = ch;
    i += 1;
  }
  return i;
}

/** Source text with comments blanked and each string literal replaced by spaces of the same length. */
function maskLiterals(text, literals, comments) {
  const chars = text.split('');
  for (const [start, end] of comments) for (let i = start; i < end; i += 1) chars[i] = ' ';
  for (const literal of literals) {
    for (let i = literal.start; i < literal.end && i < chars.length; i += 1) if (chars[i] !== '\n') chars[i] = ' ';
    chars[literal.start] = '\uE000';
  }
  return chars.join('');
}

/** Top-level arguments of the call whose `(` is at `open`, as [start, end) spans. */
function callArguments(masked, open) {
  const spans = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) { spans.push([start, i]); return spans; }
    } else if (ch === ',' && depth === 1) { spans.push([start, i]); start = i + 1; }
  }
  return null;
}

const CWD_BASE = /process\.cwd\(\)/;
const PURE_CLIMB = /^(?:\.|\.\.(?:\/\.\.)*)$/;

/** A folder relative to the file's folder that an expression names, or null. */
function fileBaseFolder(code) {
  const compact = code.replace(/\s+/g, '').replace(/\b(?:path|posix|url)\./g, '');
  const location = /^((?:dirname\()*)(__dirname|import\.meta\.dirname|__filename|import\.meta\.filename|fileURLToPath\(import\.meta\.url\)|fileURLToPath\(newURL\((['"`])([^'"`$]*)\3,import\.meta\.url\)\))(\)*)$/.exec(compact);
  if (!location) return null;
  const climbs = location[1].length / 'dirname('.length;
  if (location[5].length !== climbs) return null;
  const start = location[4] !== undefined ? location[4] || '.' : '.';
  const fileItself = location[4] === undefined && !/__dirname|import\.meta\.dirname/.test(location[2]);
  return path.posix.join(start, ...(fileItself ? ['_file_'] : []), ...Array(climbs).fill('..'));
}

/** The operand that ends just before `end` in masked code. */
function operandBefore(masked, end) {
  let i = end;
  while (i > 0 && /\s/.test(masked[i - 1])) i -= 1;
  const stop = i;
  if (masked[i - 1] === ')') {
    let depth = 0;
    while (i > 0) {
      i -= 1;
      if (masked[i] === ')') depth += 1;
      else if (masked[i] === '(' && --depth === 0) break;
    }
  }
  while (i > 0 && /[\w$.]/.test(masked[i - 1])) i -= 1;
  return masked.slice(i, stop);
}

/** Repository paths a file names, with line and resolution bases. */
function fileReferences(text, file) {
  const { literals, comments, unterminated } = stringLiterals(text, { hashComments: HASH_COMMENTS.test(file) });
  const refs = [];
  if (unterminated !== null) refs.push({ line: unterminated, candidates: [], unreadable: true });
  const relative = (value, bases) => bases.map((from) => ({ from, path: value }));
  const lineAt = (index) => text.slice(0, index).split('\n').length;
  const fromLiteral = (value, line, computed = false) => {
    if (/^[./]*$/.test(value) && !computed) return;
    if (value.startsWith('./') || value.startsWith('../')) {
      refs.push({ line, candidates: relative(value, ['file', 'workspace']), computed });
    } else if (/^[A-Za-z0-9_.@-]+\//.test(value)) {
      refs.push({ line, candidates: relative(value, ['repo']), computed });
    }
  };
  // An outer template masks its ${} code from the call scanner. Read each
  // expression recursively so nested literals, joins and URLs stay visible.
  for (const literal of literals) {
    if (!literal.dynamic) continue;
    for (const expression of literal.expressions) {
      for (const ref of fileReferences(expression, file)) refs.push({ ...ref, line: literal.line + ref.line - 1 });
    }
  }
  const consumed = new Set();
  const masked = maskLiterals(text, literals, comments);
  const byStart = new Map(literals.map((literal) => [literal.start, literal]));
  const calls = [];
  const call = /\b(?:join|resolve|URL)\s*\(/g;
  let match;
  while ((match = call.exec(masked))) {
    const spans = callArguments(masked, match.index + match[0].length - 1);
    if (!spans) continue;
    const args = spans.map(([start, end]) => {
      const raw = masked.slice(start, end);
      const trimmedStart = start + (raw.length - raw.trimStart().length);
      const literal = byStart.get(trimmedStart);
      const whole = literal && masked.slice(literal.end, end).trim() === '';
      if (whole && !literal.dynamic) return { value: literal.value, start: literal.start };
      return { code: text.slice(start, end).trim() };
    });
    calls.push({ index: match.index, spans, args, kind: match[0].slice(0, match[0].indexOf('(')).trim() });
  }

  // Names bound to this file's folder or a folder above it. Paths built on
  // them resolve from there; any unfollowed use above the file is unverifiable.
  const bindings = new Map();
  const callAt = new Map(calls.map((entry) => [entry.index, entry]));
  for (const declaration of masked.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g)) {
    const exprStart = declaration.index + declaration[0].length;
    const rest = masked.slice(exprStart);
    const end = rest.search(/[;\n]/);
    const expr = text.slice(exprStart, exprStart + (end === -1 ? rest.length : end));
    let folder = null;
    const head = /^(?:path\.|posix\.)?(?:join|resolve)\s*\(/.exec(rest);
    const joinCall = head && callAt.get(exprStart + head[0].search(/(?:join|resolve)/));
    if (joinCall) {
      const base = fileBaseFolder(joinCall.args[0]?.code ?? '');
      if (base !== null && joinCall.args.slice(1).every((arg) => arg.value !== undefined)) {
        folder = path.posix.join(base, ...joinCall.args.slice(1).map((arg) => arg.value));
      }
    } else folder = fileBaseFolder(expr);
    if (folder === null || !PURE_CLIMB.test(folder)) continue;
    bindings.set(declaration[1], {
      folder, line: lineAt(declaration.index), declared: declaration.index + declaration[0].indexOf(declaration[1], 3), span: [exprStart, exprStart + expr.length],
    });
  }
  const baseFolder = (code) => {
    const name = code.trim();
    return bindings.has(name) ? bindings.get(name).folder : fileBaseFolder(code);
  };

  const followedTemplates = new Set();
  for (const literal of literals) {
    if (!literal.dynamic || !literal.value.startsWith('^@')) continue;
    const base = baseFolder(literal.expressions[0]);
    if (base === null) continue;
    followedTemplates.add(literal);
    consumed.add(literal.start);
    const tail = literal.value.slice('^@'.length);
    const cut = tail.indexOf('^@');
    const computed = cut !== -1;
    const staticTail = computed ? tail.slice(0, tail.slice(0, cut).lastIndexOf('/') + 1) : tail;
    refs.push({ line: literal.line, candidates: relative(path.posix.join(base, `.${staticTail}`), ['file']), computed });
  }
  for (const plus of masked.matchAll(/\+\s*\uE000/g)) {
    const base = baseFolder(operandBefore(masked, plus.index));
    const literal = byStart.get(plus.index + plus[0].length - 1);
    if (base === null || !literal) continue;
    consumed.add(literal.start);
    const value = literal.dynamic ? literal.value.slice(0, literal.value.indexOf('^@')) : literal.value;
    refs.push({ line: literal.line, candidates: relative(path.posix.join(base, `.${value}`), ['file']), computed: literal.dynamic });
  }

  for (const [name, binding] of bindings) {
    const pattern = `(?<![\\w$])${name.replace(/[$\\]/g, '\\$&')}(?![\\w$])`;
    const inCode = [...masked.matchAll(new RegExp(pattern, 'g'))].filter((use) => use.index !== binding.declared
      && !/\b(?:join|resolve|relative)\s*\(\s*$/.test(masked.slice(Math.max(0, use.index - 40), use.index))
      && !/^\s*\+\s*\uE000/.test(masked.slice(use.index + name.length)));
    const inTemplates = literals.flatMap((literal) => literal.expressions
      .filter((code, k) => !(k === 0 && followedTemplates.has(literal) && code.trim() === name))
      .filter((code) => new RegExp(pattern).test(code)));
    const unfollowed = inCode.length + inTemplates.length;
    if (unfollowed > 0) refs.push({ line: binding.line, candidates: relative(binding.folder, ['file']), computed: true, binding: true });
  }

  const inBinding = (index) => [...bindings.values()].some(({ span: [start, end] }) => index >= start && index < end);
  for (const { index, spans, args, kind } of calls) {
    if (inBinding(index)) {
      for (const arg of args) if (arg.start !== undefined) consumed.add(arg.start);
      continue;
    }
    if (kind === 'URL' && args[0]?.value === undefined && /\bimport\.meta\.url\b/.test(args[1]?.code ?? '')) {
      const [spanStart, spanEnd] = spans[0];
      const raw = masked.slice(spanStart, spanEnd);
      const literal = byStart.get(spanStart + raw.length - raw.trimStart().length);
      if (literal) {
        const prefix = literal.dynamic ? literal.value.slice(0, literal.value.indexOf('^@')) : literal.value;
        refs.push({ line: lineAt(spanStart), candidates: relative(prefix, ['file']), computed: true });
        consumed.add(literal.start);
      }
    }
    const boundBase = args[0]?.code ? baseFolder(args[0].code) : null;
    // join(root, name) has no literal suffix for the loop below to follow, but
    // can still name any file under root. Treat its whole base as unverifiable.
    if (boundBase !== null && args.slice(1).some((arg) => arg.value === undefined)) {
      let prefixEnd = 1;
      while (prefixEnd < args.length && args[prefixEnd].value !== undefined) prefixEnd += 1;
      const prefix = path.posix.join(...args.slice(1, prefixEnd).map((arg) => arg.value));
      refs.push({ line: lineAt(spans[0][0]), candidates: relative(path.posix.join(boundBase, prefix), ['file']), computed: true });
    }
    for (let i = 0; i < args.length; i += 1) {
      if (args[i].value === undefined) continue;
      let j = i;
      while (j < args.length && args[j].value !== undefined) j += 1;
      const joined = path.posix.join(...args.slice(i, j).map((arg) => arg.value));
      const base = i > 0 ? args[i - 1].code : null;
      const computed = j < args.length;
      const line = lineAt(spans[i][0]);
      for (const arg of args.slice(i, j)) consumed.add(arg.start);
      const importMetaBase = kind === 'URL' && i === 0 && /\bimport\.meta\.url\b/.test(args[1]?.code ?? '');
      const folder = base && baseFolder(base);
      if (importMetaBase) {
        refs.push({ line, candidates: relative(joined, ['file']), computed: j < args.length - 1 });
      } else if (folder !== null && folder !== undefined && base) {
        refs.push({ line, candidates: relative(path.posix.join(folder, joined), ['file']), computed });
      } else if (base && CWD_BASE.test(base)) refs.push({ line, candidates: relative(joined, ['workspace', 'repo']), computed });
      else if (joined.startsWith('..')) {
        if (!base) refs.push({ line, candidates: relative(joined, ['file', 'workspace']), computed });
      } else if (/^[A-Za-z0-9_.@-]+\/[^/]/.test(joined)) {
        refs.push({ line, candidates: relative(joined, ['repo']), computed });
      }
      i = j;
    }
  }
  for (const literal of literals) {
    if (consumed.has(literal.start)) continue;
    if (!literal.dynamic) { fromLiteral(literal.value, literal.line); continue; }
    const prefix = literal.value.slice(0, literal.value.indexOf('^@'));
    const folder = prefix.slice(0, prefix.lastIndexOf('/') + 1);
    fromLiteral(folder, literal.line, true);
  }
  return refs;
}

// Folders whose tests run with that folder as the working directory.
const WORKSPACES = ['main/', 'frontend/', 'shared/', 'native/', 'glasses/', 'packages/runpane-py/', 'packages/runpane/', 'packages/pane-cloud-contract/', 'relay/', 'direct/'];
const SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.json', '.d.ts', '/index.ts', '/index.tsx', '/index.js'];

/** Tracked files and every folder that holds one. */
function treeIndex(files) {
  const fileSet = new Set(files);
  const dirs = new Set(['']);
  for (const file of files) {
    let dir = path.posix.dirname(file);
    while (dir !== '.' && !dirs.has(dir)) { dirs.add(dir); dir = path.posix.dirname(dir); }
  }
  const topDirs = new Set(files.map((file) => file.split('/')[0]).filter((top) => dirs.has(top)));
  return { files: fileSet, dirs, topDirs };
}

function workspaceOf(file) {
  return (WORKSPACES.find((ws) => file.startsWith(ws)) ?? '/').slice(0, -1);
}

/** The tracked path a candidate names, or null when it names nothing. */
function resolveCandidate(file, { from, path: target }, tree) {
  const clean = target.replace(/[?#].+$/, '');
  if (!clean) return null;
  if (from === 'repo' && !tree.topDirs.has(clean.split('/')[0]) && !tree.files.has(clean.split('/')[0])) return null;
  const base = { file: path.posix.dirname(file), workspace: workspaceOf(file), repo: '' }[from];
  let resolved = path.posix.normalize(path.posix.join(base || '.', clean)).replace(/\/+$/, '');
  if (resolved === '.') resolved = '';
  if (resolved.startsWith('..')) return null;
  if (tree.dirs.has(resolved)) return { path: resolved, dir: true };
  for (const suffix of SUFFIXES) {
    for (const stem of [resolved, resolved.replace(/\.[cm]?js$/, '')]) {
      if (tree.files.has(stem + suffix)) return { path: stem + suffix, dir: false };
    }
  }
  return null;
}

/** Whether a tracked path is inside a list of inputs (folders end in /). */
function covers(inputs, target, dir = false) {
  const probe = dir ? `${target}/` : target;
  return inputs.some((input) => (input.endsWith('/') || input.endsWith('*') ? probe.startsWith(input.replace(/\*$/, '')) : probe === input));
}

/** Problems with the map, workflow references and test-inventory references. */
export function mapProblems({ lanes, laneFree, files, workflowText, testLanes = [] }) {
  const problems = [];
  const workflowJobs = workflowJobIds(workflowText);
  if (Object.keys(lanes).length === 0) problems.push('LANES is empty, so nothing could be selected.');
  const seen = new Map();
  for (const [lane, { jobs, inputs }] of Object.entries(lanes)) {
    if (!jobs?.length) problems.push(`lane ${lane}: names no job.`);
    if (!inputs?.length) problems.push(`lane ${lane}: names no input.`);
    for (const job of jobs ?? []) {
      if (seen.has(job)) problems.push(`lane ${lane}: job ${job} is also in lane ${seen.get(job)}.`);
      seen.set(job, lane);
      if (!EXPECTED_JOBS.includes(job)) problems.push(`lane ${lane}: job ${job} is not in scripts/ci-gate.mjs EXPECTED_JOBS.`);
      if (!workflowJobs.includes(job)) problems.push(`lane ${lane}: job ${job} is not in quality.yml.`);
    }
    for (const input of inputs ?? []) {
      if (!files.some((file) => covers([input], file))) problems.push(`lane ${lane}: input ${input} names no tracked file.`);
    }
  }
  for (const entry of laneFree) {
    if (!files.some((file) => covers([entry], file))) problems.push(`LANE_FREE entry ${entry} names no tracked file.`);
  }

  // A path or pnpm filter in a lane job must be in that lane, or unmapped so
  // changing it runs every lane.
  const tree = treeIndex(files);
  const entries = [...Object.values(lanes).flatMap(({ inputs }) => inputs ?? []), ...laneFree];
  for (const [lane, { jobs, inputs }] of Object.entries(lanes)) {
    for (const job of jobs ?? []) {
      const block = jobBlock(workflowText, job).split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
      const namedPaths = [...block.matchAll(/[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@-]+)+/g)].map((m) => m[0]);
      namedPaths.push(...files.filter((file) => !file.includes('/') && block.includes(file)));
      const named = [...new Map(namedPaths.map((name) => resolveCandidate('', { from: 'repo', path: name }, tree))
        .filter(Boolean).map((target) => [target.path, target])).values()];
      for (const m of block.matchAll(/--filter\s+'?([A-Za-z0-9_-]+)/g)) {
        if (!FILTERS[m[1]]) problems.push(`lane ${lane}: job ${job} filters pnpm workspace ${m[1]}, which FILTERS does not map to a folder.`);
        else named.push({ path: FILTERS[m[1]].slice(0, -1), dir: true });
      }
      for (const target of named) {
        const inLane = covers(inputs, target.path, target.dir);
        const named = covers(entries, target.path, target.dir) || (target.dir && entries.some((entry) => entry.startsWith(`${target.path}/`)));
        if (!inLane && named) problems.push(`lane ${lane}: job ${job} names ${target.path} in quality.yml, which is outside the lane's inputs.`);
      }
    }
  }

  for (const { workflow, job, list, files: resolvedFiles } of testLanes) {
    const lane = Object.entries(lanes).find(([, { jobs }]) => jobs?.includes(job))?.[0];
    if (workflow !== 'quality.yml' || !lane) continue;
    let named = list.named ?? [];
    if (list.glob) named = files.filter((file) => list.glob.test(file));
    else if (list.vitest) named = resolvedFiles ?? files.filter((file) => file.startsWith(`${list.vitest}/`) && TEST_FILE_PATTERNS.some((pattern) => pattern.test(file)));
    else if (list.playwright) named = [list.playwright, ...(resolvedFiles ?? [])];
    for (const file of named) {
      if (!covers(lanes[lane].inputs, file) && covers(entries, file)) problems.push(`lane ${lane}: job ${job} runs ${file} (scripts/ci-test-inventory.mjs), which is outside the lane's inputs.`);
    }
  }
  return problems;
}

/** One job's lines in a workflow file. */
function jobBlock(workflowText, job) {
  const lines = workflowText.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`  ${job}:`));
  if (start === -1) return '';
  const end = lines.findIndex((line, i) => i > start && /^ {2}[A-Za-z0-9_-]+:/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

/** References from a lane's inputs to paths that select other lanes. */
export function guardViolations({ lanes, laneFree = LANE_FREE, files, read, notRead = NOT_READ }) {
  const tree = treeIndex(files);
  const entries = [...Object.values(lanes).flatMap(({ inputs }) => inputs), ...laneFree];
  const selects = ({ path: target, dir }) => covers(entries, target, dir)
    || (dir && entries.some((entry) => entry.startsWith(target ? `${target}/` : '')));
  const violations = [];
  const refsByFile = new Map();
  const refsOf = (file) => {
    if (!refsByFile.has(file)) refsByFile.set(file, SCANNED.test(file) ? fileReferences(read(file), file) : []);
    return refsByFile.get(file);
  };
  for (const [lane, { inputs }] of Object.entries(lanes)) {
    for (const file of files) {
      if (!covers(inputs, file)) continue;
      for (const ref of refsOf(file)) {
        if (ref.unreadable) violations.push({ lane, file, line: ref.line, target: '(unreadable)', unreadable: true });
        for (const candidate of ref.candidates) {
          const target = resolveCandidate(file, candidate, tree);
          if (!target || covers(inputs, target.path, target.dir) || !selects(target)) continue;
          if (notRead.some((entry) => entry.file === file && entry.target === (target.path || '.') && (!entry.lanes || entry.lanes.includes(lane)))) continue;
          violations.push({ lane, file, line: ref.line, target: target.path || '.', computed: ref.computed });
        }
      }
    }
  }
  const unique = new Map(violations.map((v) => [`${v.lane} ${v.file}:${v.line} ${v.target}`, v]));
  return [...unique.values()];
}

const RELEASE_REF = /^(?:refs\/(?:heads|tags)\/)?release/i;

/** The jobs a run may skip. Unknown input and every error run every job. */
export function selection({ event, changed, lanes = LANES, laneFree = LANE_FREE, ref = '', baseRef = '', headRef = '' }) {
  const runAll = (why) => ({ skip: {}, why });
  try {
    if (event !== 'pull_request') return runAll(`a ${event ?? 'unknown'} run checks everything`);
    if (RELEASE_REF.test(ref) || RELEASE_REF.test(baseRef) || RELEASE_REF.test(headRef) || ref.startsWith('refs/tags/')) {
      return runAll('release runs check everything');
    }
    if (!Array.isArray(changed)) return runAll('the pull request base or diff could not be read');
    if (changed.length === 0) return runAll('the diff lists no files');
    if (changed.some((file) => !file || file.includes('\\'))) {
      return runAll('the diff contains an unreadable path');
    }
    const unknown = changed.filter((file) => !covers(laneFree, file)
      && !Object.values(lanes).some(({ inputs }) => covers(inputs, file)));
    if (unknown.length > 0) return runAll(`${unknown[0]}${unknown.length > 1 ? ` and ${unknown.length - 1} more` : ''} is in no lane's inputs`);
    const skip = {};
    for (const [lane, { jobs, inputs }] of Object.entries(lanes)) {
      if (changed.some((file) => covers(inputs, file))) continue;
      for (const job of jobs) skip[job] = `no changed path is in the ${lane} lane's inputs`;
    }
    return { skip, why: `${changed.length} changed path${changed.length === 1 ? '' : 's'}, all inside lane inputs or LANE_FREE` };
  } catch (error) {
    return runAll(`lane selection failed: ${error.message}`);
  }
}

const REPO = fileURLToPath(new URL('..', import.meta.url));

function gitProgram() {
  if (process.platform !== 'win32') return 'git';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir || dir === '.') continue;
    for (const name of ['git.exe', 'git.cmd']) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'git';
}

function git(args) {
  const result = spawnSync(gitProgram(), args, { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 30 });
  return result.status === 0 ? result.stdout : null;
}

/** The merge commit's diff against its first parent, with no rename folding. */
function changedPaths() {
  if (git(['rev-parse', '--verify', '--quiet', 'HEAD^2']) === null) return null;
  const listing = git(['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD']);
  return listing === null ? null : listing.split('\n').filter(Boolean);
}

function runGuard() {
  const listing = git(['ls-files', '-z']);
  if (listing === null) throw new Error('git ls-files failed, so the guard cannot read the tree.');
  const files = listing.split('\0').filter(Boolean);
  const problems = mapProblems({
    lanes: LANES,
    laneFree: LANE_FREE,
    files,
    workflowText: readFileSync(path.join(REPO, '.github/workflows/quality.yml'), 'utf8'),
    testLanes: TEST_LANES,
  });
  const selectedJobs = Object.values(LANES).flatMap(({ jobs }) => jobs);
  for (const job of SKIPPABLE_JOBS) {
    if (!selectedJobs.includes(job)) problems.push(`${job}: is skippable in scripts/ci-gate.mjs but no lane selects it.`);
  }
  for (const job of selectedJobs) {
    if (!SKIPPABLE_JOBS.includes(job)) problems.push(`${job}: a lane selects it, but scripts/ci-gate.mjs does not make it skippable.`);
  }
  for (const v of guardViolations({ lanes: LANES, files, read: (file) => readFileSync(path.join(REPO, file), 'utf8') })) {
    if (v.unreadable) {
      problems.push(`${v.file}:${v.line} opens a template literal that never closes, so the guard cannot read the rest of the file for the ${v.lane} lane. Fix the file, or the scanner in scripts/ci-affected.mjs if the file is valid.`);
      continue;
    }
    problems.push(`${v.file}:${v.line} ${v.computed ? 'builds a path under' : 'reads'} ${v.target}, which is outside the ${v.lane} lane's inputs in scripts/ci-affected.mjs. Add it to that lane (or to NOT_READ with a reason), or a change there skips this lane.`);
  }
  for (const problem of problems) console.error(`::error title=Lane selection::${problem}`);
  return problems.length === 0;
}

function main() {
  const [command] = process.argv.slice(2);
  if (command !== 'guard' && command !== 'manifest') throw new Error(`Unknown command ${command ?? '(none)'}. Use \`guard\` or \`manifest\`.`);
  if (!runGuard()) { process.exitCode = 1; return; }
  if (command === 'guard') { console.log('Lane map and reference guard: ok.'); return; }
  const event = process.env.GITHUB_EVENT_NAME;
  let changed = [];
  if (event === 'pull_request') {
    try { changed = changedPaths(); } catch { changed = null; }
  }
  const { skip, why } = selection({
    event,
    changed,
    ref: process.env.GITHUB_REF,
    baseRef: process.env.GITHUB_BASE_REF,
    headRef: process.env.GITHUB_HEAD_REF,
  });
  const lines = ['### Lane selection', `Runs everything unless every changed path is inside a lane: ${why}.`, ''];
  for (const [job, reason] of Object.entries(skip)) lines.push(`- skip ${job}: ${reason}`);
  if (Object.keys(skip).length === 0) lines.push('- every lane runs');
  const markdown = `${lines.join('\n')}\n`;
  process.stderr.write(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  process.stdout.write(`skip=${JSON.stringify(skip)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
