// Time of three renderer paths at a commit against the working tree.
//   node --js-base-64 scripts/benchmark-renderer-hot-paths.mjs origin/main
//   node scripts/benchmark-renderer-hot-paths.mjs origin/main --serve   # open the printed address in Chromium
//
// Bundles the real modules of both versions (no build needed; a commit's sources
// come from git) and gives both the same inputs. Samples alternate between the
// versions, and every pair of outputs must match. JavaScript time only: layout,
// paint and the system clipboard are not included.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build, buildSync } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serve = process.argv.includes('--serve');
const ref = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (!ref) {
  console.error('Name the commit to compare with, for example: node --js-base-64 scripts/benchmark-renderer-hot-paths.mjs origin/main');
  process.exit(1);
}

/** Pane's own lookup: on Windows a bare `git` could run a file of that name from the repository. */
function findGit() {
  const { text } = buildSync({ entryPoints: [path.join(root, 'main/src/utils/windowsProgram.ts')], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0];
  const module = { exports: {} };
  new Function('module', 'exports', 'require', text)(module, module.exports, createRequire(import.meta.url));
  return module.exports.windowsProgramToStart('git', { cwd: root });
}
const gitProgram = findGit();
const git = async (...args) => (await promisify(execFile)(gitProgram, args, { cwd: root, maxBuffer: 64 * 1024 * 1024 })).stdout;
const commit = (await git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`)).trim();

/** Reads the repository's own sources from the commit instead of the working tree. */
const fromCommit = {
  name: 'from-commit',
  setup(bundler) {
    bundler.onLoad({ filter: /\.tsx?$/ }, async ({ path: file }) => {
      const relative = path.relative(root, file).replaceAll('\\', '/');
      if (relative.startsWith('..') || relative.includes('node_modules/')) return undefined;
      return { contents: await git('show', `${commit}:${relative}`), loader: file.endsWith('x') ? 'tsx' : 'ts', resolveDir: path.dirname(file) };
    });
  },
};

async function bundle(globalName, plugins) {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export { ConversationPickerView } from './components/chatTab/ConversationPicker';
        export { ChatAttachmentAdapter } from './components/chatTab/chatAttachments';
        export { decodeOsc52Write } from './utils/terminalClipboard';
        export { createElement } from 'react';
        export { renderToStaticMarkup } from 'react-dom/server.browser';`,
      resolveDir: path.join(root, 'frontend/src'),
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName, jsx: 'automatic', plugins,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  return outputFiles[0].text;
}

/** Runs in Node or in a page, on the two bundles and `{ images, copies }`. */
async function measure(before, after, { images, copies }) {
  const median = values => [...values].sort((a, b) => a - b)[values.length >> 1];
  const rows = [];
  async function compare(name, batch, expected, workload) {
    const runs = [workload(before), workload(after)];
    const times = [[], []];
    for (let sample = -5; sample < 21; sample += 1) {
      const outputs = [];
      for (const v of sample % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        for (let i = 0; i < batch; i += 1) outputs[v] = await runs[v](sample + 5);
        const time = (performance.now() - start) / batch;
        if (sample >= 0) times[v].push(time);
      }
      const [a, b] = outputs.map(output => JSON.stringify(output));
      if (a !== b || (expected !== undefined && a !== JSON.stringify(expected))) throw new Error(`Wrong output: ${name}`);
    }
    const [was, is] = times.map(median);
    rows.push([name, was.toFixed(3), is.toFixed(3), `${(was / is).toFixed(1)}x`]);
  }

  const now = new Date('2026-06-15T15:00:00');
  const picker = (count, hoursApart) => {
    const list = Array.from({ length: count }, (_, i) => ({
      sessionId: `session-${i}`, title: `Conversation ${i}`, updatedAt: new Date(now.getTime() - i * hoursApart * 3_600_000).toISOString(),
      current: i === 0, openIn: i % 37 === 17 ? { panelId: 'other', title: 'Review' } : undefined,
    }));
    return selected => ({ rows: list, selected, filter: '', now, busy: false });
  };
  const elements = props => version => selected => version.ConversationPickerView(props(selected));
  for (const count of [256, 1000]) await compare(`picker, ${count} dated rows`, 1, undefined, elements(picker(count, 4)));
  const thousand = picker(1000, 4);
  await compare('picker, 1000 dated rows + React', 1, undefined, version => selected => version.renderToStaticMarkup(version.createElement(version.ConversationPickerView, thousand(selected))));
  await compare('control: picker, 64 rows from today', 20, undefined, elements(picker(64, 0.2)));

  for (const { name, base64 } of images) {
    const file = new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], name, { type: 'image/png' });
    await compare(`image, ${name}, ${file.size} bytes`, 1, `data:image/png;base64,${base64}`, version => async () => {
      const adapter = new version.ChatAttachmentAdapter({ images: true });
      const { value } = await adapter.add({ file }).next();
      return (await adapter.send(value)).content[0].image;
    });
  }

  for (const { name, text, base64 } of copies) await compare(`${name}, ${text.length} characters`, 20, text, version => () => version.decodeOsc52Write(`c;${base64}`));

  const line = cells => cells.map((cell, i) => i ? cell.padStart(10) : cell.padEnd(48)).join('');
  return [
    navigator.userAgent,
    `Uint8Array.prototype.toBase64: ${'toBase64' in Uint8Array.prototype ? 'yes' : 'no, so the image rows time the fallback'}`,
    line(['median ms', 'before', 'after', 'speedup']), ...rows.map(line), 'every pair of outputs matched',
  ].join('\n');
}

const copy = (name, text) => ({ name, text, base64: Buffer.from(text).toString('base64') });
const source = fs.readFileSync(path.join(root, 'frontend/src/components/chatTab/ChatTabPanel.tsx'), 'utf8');
const inputs = {
  images: ['screenshot-diff.png', 'screenshot-run.png'].map(name => ({ name, base64: fs.readFileSync(path.join(root, 'screenshots', name)).toString('base64') })),
  copies: [copy('terminal copy', source), copy('control: terminal copy', source.slice(0, 340))],
};
const script = `${(await Promise.all([bundle('before', [fromCommit]), bundle('after', [])])).join('\n')}\n${measure}`;
console.log(`before = ${commit.slice(0, 9)}, after = working tree`);

if (serve) {
  const page = '<!doctype html><meta charset="utf-8"><title>Renderer benchmark</title><pre>Running…</pre><script src="/run.js"></script>';
  const run = `${script}\nmeasure(before, after, ${JSON.stringify(inputs)}).catch(error => error.stack).then(text => { document.querySelector('pre').textContent = text; });`;
  createServer((request, response) => {
    const isScript = request.url === '/run.js';
    // Isolating the page gives it the finer clock (5 µs instead of 100).
    response.writeHead(200, {
      'Content-Type': `${isScript ? 'text/javascript' : 'text/html'}; charset=utf-8`, 'Cache-Control': 'no-store',
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
    }).end(isScript ? run : page);
  }).listen(0, '127.0.0.1', function listening() {
    console.log(`Open http://127.0.0.1:${this.address().port}/ in Chromium; reload to run again, Ctrl+C to stop.`);
  });
} else {
  console.log(await new Function('inputs', `${script}\nreturn measure(before, after, inputs);`)(inputs));
  // React's server renderer leaves a MessageChannel open, which would keep Node running.
  process.exit();
}
