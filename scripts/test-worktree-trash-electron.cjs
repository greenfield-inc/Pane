// Run with Node: node scripts/test-worktree-trash-electron.cjs
// Uses a real Electron main process: plain Node cannot expose ASAR self-locking.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (!process.versions.electron) {
  const fs = require('node:fs');
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-asar-regression-'));
  const env = { ...process.env, PANE_DIR: path.join(root, 'pane-data') };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const child = spawnSync(require('electron'), [__filename, root], {
      env, windowsHide: true, encoding: 'utf8', timeout: 60_000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr || child.stdout);
    process.stdout.write(child.stdout);
  } finally {
    // spawnSync has waited for child exit before cleanup; never race its rm.
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith('pane-asar-regression-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
} else {
  const fs = require('original-fs');
  const { app } = require('electron');
  const Module = require('node:module');
  const ts = require('typescript');
  const root = process.argv[2];
  app.setPath('userData', path.join(root, 'profile'));
  app.disableHardwareAcceleration();

  // Load the service without building or changing the app/native SQLite ABI.
  function loadTs(filename) {
    const loaded = new Module(filename, module);
    loaded.filename = filename;
    loaded.paths = Module._nodeModulePaths(path.dirname(filename));
    const originalRequire = loaded.require.bind(loaded);
    loaded.require = id => {
      if (id.startsWith('.')) {
        const target = path.resolve(path.dirname(filename), `${id}.ts`);
        if (fs.existsSync(target)) return loadTs(target);
      }
      return originalRequire(id);
    };
    loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText, filename);
    return loaded.exports;
  }

  const patchedFs = require('node:fs');
  const { Worker } = require('node:worker_threads');
  const ownArchive = path.join(process.resourcesPath, 'default_app.asar');
  const transpile = filename => ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;

  /** A dependency's archive inside a worktree, as `pnpm install` of an Electron app leaves it. */
  function plantWorktree(name) {
    const worktree = path.join(root, name);
    const resources = path.join(worktree, 'node_modules', 'electron', 'dist', 'resources');
    fs.mkdirSync(resources, { recursive: true });
    const archive = path.join(resources, 'default_app.asar');
    fs.copyFileSync(ownArchive, archive);
    return { worktree, archive };
  }

  /** What Pane's scans do to every file in a worktree, through Electron's patched fs. */
  async function touchLikePane(worktree, archive) {
    patchedFs.lstatSync(archive);
    patchedFs.statSync(archive);
    patchedFs.existsSync(archive);
    patchedFs.realpathSync(archive);
    await patchedFs.promises.stat(archive);
    await patchedFs.promises.readdir(worktree, { recursive: true });
  }

  /**
   * The lock that left worktree folders behind on Windows: Electron opens any
   * .asar its fs is asked about and keeps it open, so the file cannot be
   * deleted and no folder above it can be moved. main/src/asarGuard.ts stops it.
   */
  async function checkAsarGuard() {
    if (process.platform === 'win32') {
      // Control: without the guard this Electron still locks, so the checks below can fail.
      const control = plantWorktree('control');
      await touchLikePane(control.worktree, control.archive);
      assert.throws(() => fs.renameSync(control.worktree, `${control.worktree}-moved`), /EPERM|EBUSY|EACCES/,
        'expected an unguarded Electron to lock the archive; if it no longer does, asarGuard may be obsolete');
    }

    const guardSource = path.resolve(__dirname, '../main/src/asarGuard.ts');
    assert.equal(loadTs(guardSource).installAsarGuard(), 'installed', 'this Electron no longer has the asar path hook asarGuard narrows');

    const guarded = plantWorktree('guarded');
    await touchLikePane(guarded.worktree, guarded.archive);
    assert.equal(patchedFs.statSync(guarded.archive).isFile(), true, 'a foreign .asar must read as an ordinary file');
    const moved = `${guarded.worktree}-moved`;
    fs.renameSync(guarded.worktree, moved);
    fs.rmSync(moved, { recursive: true });
    assert.equal(fs.existsSync(moved), false, 'a worktree Pane has scanned must still move and delete');

    assert.ok(patchedFs.readdirSync(ownArchive).length > 0, 'the app must still read inside its own archive');
    // A packaged Pane loads its code this way. On Windows the module loader asks about the
    // extended-length form of the path (\\?\C:\...), which the guard must still call its own.
    // Resolved, not run: this file would open Electron's default window. Resolving is the step that failed.
    const ownModule = path.join(ownArchive, 'default_app.js');
    assert.equal(Object.keys(require.cache).includes(ownModule), false, 'the module must not be loaded yet, or this proves nothing');
    assert.equal(require.resolve(ownModule), ownModule, 'the app must still find a module inside its own archive');
    // The same archive through a link: process.resourcesPath keeps the link, __dirname inside the archive does not.
    const guardExports = loadTs(guardSource);
    const linked = path.join(root, 'linked-resources');
    fs.symlinkSync(process.resourcesPath, linked, process.platform === 'win32' ? 'junction' : 'dir');
    const viaLink = { splitPath: candidate => ({ isAsar: true, asarPath: candidate, filePath: '' }) };
    guardExports.narrowAsarSplitPath(viaLink, guardExports.ownResourceRoots(linked));
    assert.equal(viaLink.splitPath(ownModule).isAsar, true, 'the real path of a linked resources folder must count as the app\'s own');
    assert.equal(viaLink.splitPath(path.join(linked, 'default_app.asar', 'package.json')).isAsar, true, 'the link path must count too');

    // Each thread has its own patched fs: the size walker's worker loads the guard itself.
    const inWorker = plantWorktree('worker');
    const guardScript = path.join(root, 'asarGuard.js');
    fs.writeFileSync(guardScript, transpile(guardSource));
    await new Promise((resolve, reject) => {
      const worker = new Worker(
        'const { workerData, parentPort } = require("node:worker_threads"); require(workerData.guard); require("node:fs").lstatSync(workerData.archive); parentPort.postMessage("done");',
        { eval: true, workerData: { guard: guardScript, archive: inWorker.archive } },
      );
      worker.once('message', () => worker.terminate().then(resolve, reject));
      worker.once('error', reject);
    });
    fs.rmSync(inWorker.worktree, { recursive: true });
    assert.equal(fs.existsSync(inWorker.worktree), false, 'a worktree a worker thread has scanned must still delete');
    console.log(`PASS asar guard keeps scanned worktrees removable (Electron ${process.versions.electron}, ${process.platform})`);
  }

  (async () => {
    await checkAsarGuard();
    const { sweepWorktreeTrash } = loadTs(path.resolve(__dirname, '../main/src/services/worktreeTrash.ts'));
    const common = path.join(root, 'common');
    const trash = path.join(common, 'pane-trash', 'dependency');
    fs.mkdirSync(trash, { recursive: true });
    fs.copyFileSync(path.join(process.resourcesPath, 'default_app.asar'), path.join(trash, 'default_app.asar'));
    const sentinel = path.join(root, 'keep.txt');
    fs.writeFileSync(sentinel, 'preserved');
    const noAsar = process.noAsar;
    await sweepWorktreeTrash(root, { environment: 'native' }, {
      execFile: async () => ({ stdout: common, stderr: '', exitCode: 0 }),
    });
    assert.equal(fs.existsSync(trash), false, 'Electron trash sweep must delete physical ASAR files');
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserved');
    assert.equal(process.noAsar, noAsar, 'must not toggle process-wide ASAR behavior');
    console.log(`PASS worktree trash ASAR regression (Electron ${process.versions.electron}, ${process.platform})`);
    app.exit(0);
  })().catch(error => {
    console.error(error);
    app.exit(1);
  });
}
