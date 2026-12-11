// Builds dist/: the page with every engine, ready to run under Electron on any of the three systems.
// Needs the repository's own `pnpm install` (patched xterm.js, esbuild). Fetches ghostty-web from npm
// and T3 Code's terminal from GitHub, both pinned.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const cache = path.join(here, '.cache');
const dist = path.join(here, 'dist');
const T3_COMMIT = '353132a5ecf5965a0a591faf266845de20a96afb';
const GHOSTTY_WEB = { 'ghostty-web': '0.4.0', 'ghostty-web-next': '0.4.0-next.25.g835eb27' };

const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();
mkdirSync(cache, { recursive: true });
for (const [name, version] of Object.entries(GHOSTTY_WEB)) {
  const dir = path.join(cache, name);
  if (existsSync(dir)) continue;
  mkdirSync(dir);
  run('npm', ['pack', `ghostty-web@${version}`, '--pack-destination', dir], cache);
  run('tar', ['xzf', readdirSync(dir).find(f => f.endsWith('.tgz'))], dir);
}
const t3 = path.join(cache, 't3code');
if (!existsSync(t3)) {
  run('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', 'https://github.com/pingdotgg/t3code', t3], cache);
  run('git', ['sparse-checkout', 'set', 'apps/web/src/terminal', 'apps/web/src/lib', 'packages/shared/src'], t3);
  run('git', ['checkout', '-q', T3_COMMIT], t3);
}

const require = createRequire(path.join(repo, 'frontend/package.json'));
let esbuild;
try { esbuild = require('esbuild'); } catch {
  const store = path.join(repo, 'node_modules/.pnpm');
  esbuild = require(path.join(store, readdirSync(store).filter(d => d.startsWith('esbuild@')).sort().pop(), 'node_modules/esbuild'));
}

/** Every name T3 Code's copied files import from its contracts package. */
function contractNames() {
  const names = new Set();
  for (const dir of ['packages/shared/src', 'apps/web/src/terminal', 'apps/web/src/lib']) {
    for (const file of readdirSync(path.join(t3, dir), { recursive: true }).filter(f => /\.tsx?$/.test(f))) {
      for (const [, list] of readFileSync(path.join(t3, dir, file), 'utf8').matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"@t3tools\/contracts"/g)) {
        for (const name of list.split(',')) { const n = name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]; if (n) names.add(n); }
      }
    }
  }
  return [...names];
}

// T3 Code's app modules the terminal surface touches but this trial does not need.
const STUBS = {
  'gt-react': 'export const msg = s => s; export const onCurrentMessagesChange = () => () => {};',
  messages: 'export const m = s => s;',
  observeResize: 'export const observeResize = (el, cb) => { const o = new ResizeObserver(cb); o.observe(el); return () => o.disconnect(); };',
  appearanceFonts: 'export const isMonospaceFamily = () => true;',
  'lib/utils': 'export const isMacPlatform = p => /mac|iphone|ipad/i.test(p ?? navigator.platform);',
  // Schema builders and key tables: any property, call or loop on them yields nothing.
  '@t3tools/contracts': `const none = new Proxy(function () {}, { get: (_t, k) => k === Symbol.iterator ? () => [][Symbol.iterator]() : k === Symbol.toPrimitive ? () => '' : ['map', 'filter', 'flatMap'].includes(k) ? () => [] : none, apply: () => none, construct: () => none });
    export { ${contractNames().map(n => `none as ${n}`).join(', ')} };`,
};
const t3Plugin = {
  name: 't3',
  setup(build) {
    const src = path.join(t3, 'apps/web/src');
    build.onResolve({ filter: /^t3-surface$/ }, () => ({ path: path.join(src, 'terminal/ghostty/surface.ts') }));
    build.onResolve({ filter: /^(gt-react|@t3tools\/contracts)$/ }, args => ({ path: args.path, namespace: 'stub' }));
    build.onResolve({ filter: /(i18n\/messages|observeResize|appearanceFonts|lib\/utils)$/ }, args => (
      args.importer.includes('t3code') ? { path: Object.keys(STUBS).find(k => args.path.endsWith(k)), namespace: 'stub' } : undefined));
    build.onResolve({ filter: /^@t3tools\/shared\// }, args => ({ path: path.join(t3, 'packages/shared/src', `${args.path.split('/').pop()}.ts`) }));
    build.onResolve({ filter: /\?url/ }, args => ({ path: path.resolve(args.resolveDir, args.path.split('?')[0]), namespace: 'asset' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: STUBS[args.path], loader: 'js' }));
    build.onLoad({ filter: /.*/, namespace: 'asset' }, args => {
      const name = `t3-${path.basename(args.path)}`;
      cpSync(args.path, path.join(dist, name));
      return { contents: `export default ${JSON.stringify(name)};`, loader: 'js' };
    });
  },
};

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
await esbuild.build({
  entryPoints: [path.join(here, 'src/page.js'), path.join(here, 'src/correctness.js')].filter(existsSync),
  outdir: dist, bundle: true, splitting: true, format: 'esm', target: 'chrome140', minify: true, keepNames: true,
  define: { 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' },
  alias: {
    'ghostty-web': path.join(cache, 'ghostty-web/package/dist/ghostty-web.js'),
    'ghostty-web-next': path.join(cache, 'ghostty-web-next/package/dist/ghostty-web.js'),
  },
  nodePaths: [path.join(repo, 'frontend/node_modules')],
  external: ['node:*', 'fs', 'path'],
  plugins: [t3Plugin],
});
for (const file of ['index.html', 'preload.cjs']) cpSync(path.join(here, 'src', file), path.join(dist, file));
for (const file of ['ghostty-vt.wasm', 'ghostty-write-pty.wasm']) cpSync(path.join(here, 'vendor', file), path.join(dist, file));
cpSync(path.join(repo, 'frontend/node_modules/@xterm/xterm/css/xterm.css'), path.join(dist, 'xterm.css'));
const fonts = path.join(repo, 'frontend/public/fonts');
for (const file of ['GeistMono-Variable.woff2', 'SymbolsNerdFontMono-Regular.woff2']) cpSync(path.join(fonts, file), path.join(dist, file));
console.log('built', dist);
