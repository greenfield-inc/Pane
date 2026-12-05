#!/usr/bin/env node
/**
 * Writes shared/theme/generatedThemePalettes.ts: every shipped theme's colour
 * tokens, resolved from frontend/src/styles/tokens/colors.css (the authored
 * source) to plain colours, for the phone and anything else outside the
 * desktop's CSS.
 *
 *   pnpm generate-theme-palettes           # rewrite the file
 *   pnpm generate-theme-palettes --check   # exit 1 when it is stale
 *
 * frontend/src/styles/themePalettes.test.ts runs the same check in the unit tests.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const colorsCss = path.join(root, 'frontend', 'src', 'styles', 'tokens', 'colors.css');
const output = path.join(root, 'shared', 'theme', 'generatedThemePalettes.ts');
const check = process.argv.includes('--check');

// The resolver is TypeScript with extensionless imports, so bundle it once instead of loading it through Node.
const bundled = await build({
  entryPoints: [path.join(root, 'shared', 'theme', 'resolveThemePalettes.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
});
const source = bundled.outputFiles[0].text;
const { resolveThemePalettes, renderThemePalettesModule } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

let text;
try {
  text = renderThemePalettesModule(resolveThemePalettes(readFileSync(colorsCss, 'utf8')));
} catch (error) {
  // The stack points into the bundled data: URL, which says nothing useful.
  console.error(`Could not resolve the theme palettes from colors.css: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
let current = '';
try {
  current = readFileSync(output, 'utf8');
} catch {
  current = '';
}

const relative = path.relative(root, output).split(path.sep).join('/');
if (check) {
  if (current !== text) {
    console.error(`${relative} is stale: colors.css changed since it was generated. Run \`pnpm generate-theme-palettes\` and commit the result.`);
    process.exit(1);
  }
  console.log(`${relative} is current.`);
} else if (current === text) {
  console.log(`${relative} is already current.`);
} else {
  writeFileSync(output, text);
  console.log(`Wrote ${relative}.`);
}
