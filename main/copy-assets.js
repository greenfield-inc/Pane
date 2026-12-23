// Copies what tsc leaves out of dist: the SQL schema, the icons and the bundled skill folders.
const fs = require('fs');
const path = require('path');

const here = (...parts) => path.join(__dirname, ...parts);

function copyFiles(from, to, names) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of names) fs.copyFileSync(path.join(from, name), path.join(to, name));
}

const withExtension = (dir, extension) => fs.readdirSync(dir).filter((name) => name.endsWith(extension));

copyFiles(here('src/database'), here('dist/main/src/database'), withExtension(here('src/database'), '.sql'));
copyFiles(here('assets'), here('dist/main/assets'), ['icon.png', 'icon-macos.png']);
copyFiles(here('assets/tray'), here('dist/main/assets/tray'), withExtension(here('assets/tray'), '.png'));
for (const dir of ['paneChatBundle', 'userSkills']) {
  fs.cpSync(here('src/services', dir), here('dist/main/src/services', dir), { recursive: true });
}
