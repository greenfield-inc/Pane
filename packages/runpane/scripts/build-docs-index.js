// Writes dist/docs-index.json: Pane's docs (docs/**/*.md and *.html) for `runpane docs search|read`, so the
// search works offline from the npm package and the copy bundled in the Pane app.
const fs = require('fs');
const path = require('path');

const docsDir = path.resolve(__dirname, '..', '..', '..', 'docs');
const outFile = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..', 'dist', 'docs-index.json');

function docFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return docFiles(full);
    return /\.(md|html)$/.test(entry.name) ? [full] : [];
  });
}

const docs = docFiles(docsDir).sort().map((file) => {
  const text = fs.readFileSync(file, 'utf8');
  const heading = file.endsWith('.html') ? /<title>(.+?)<\/title>/.exec(text) : /^#\s+(.+)$/m.exec(text);
  return {
    path: path.relative(path.dirname(docsDir), file).split(path.sep).join('/'),
    title: heading ? heading[1].trim() : path.basename(file, path.extname(file)),
    text,
  };
});
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(docs)}\n`);
