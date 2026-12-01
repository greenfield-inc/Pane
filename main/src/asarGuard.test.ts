import path from 'path';
import { describe, expect, it } from 'vitest';
import { installAsarGuard, narrowAsarSplitPath, type AsarBinding } from './asarGuard';

describe('narrowAsarSplitPath', () => {
  const own = path.resolve('/opt/Pane/resources');
  /** Stands in for Electron's binding, which calls every `.asar` path an archive. */
  const electronBinding = () => {
    const asked: string[] = [];
    const binding: AsarBinding = { splitPath: candidate => { asked.push(candidate); return { isAsar: true, asarPath: candidate, filePath: '' }; } };
    return { asked, binding };
  };

  it('treats an .asar outside Pane\'s own resources as an ordinary file, without asking Electron', () => {
    const { binding, asked } = electronBinding();
    narrowAsarSplitPath(binding, [own]);
    const foreign = path.resolve('/repos/app/worktrees/feature/node_modules/electron/dist/resources/default_app.asar');
    expect(binding.splitPath(foreign)).toEqual({ isAsar: false });
    expect(binding.splitPath(path.join(foreign, 'package.json'))).toEqual({ isAsar: false });
    expect(asked).toEqual([]);
  });

  it('still reads inside Pane\'s own archive', () => {
    const { binding, asked } = electronBinding();
    narrowAsarSplitPath(binding, [own]);
    const inside = path.join(own, 'app.asar', 'main', 'index.js');
    expect(binding.splitPath(inside)).toMatchObject({ isAsar: true });
    expect(asked).toEqual([inside]);
  });

  it('does not match a sibling folder whose name starts with the own root', () => {
    const { binding } = electronBinding();
    narrowAsarSplitPath(binding, [own]);
    expect(binding.splitPath(`${own}-copy${path.sep}app.asar`)).toEqual({ isAsar: false });
  });

  it('compares case-insensitively on Windows only', () => {
    const windows = electronBinding();
    narrowAsarSplitPath(windows.binding, [own], 'win32');
    expect(windows.binding.splitPath(path.join(own.toUpperCase(), 'app.asar'))).toMatchObject({ isAsar: true });
    const linux = electronBinding();
    narrowAsarSplitPath(linux.binding, [own], 'linux');
    expect(linux.binding.splitPath(path.join(own.toUpperCase(), 'app.asar'))).toEqual({ isAsar: false });
  });

  describe('every way Windows names Pane\'s own archive', () => {
    const resources = String.raw`C:\Program Files\Pane\resources`;
    const realResources = String.raw`D:\apps\Pane-2.4.266\resources`;
    const owned = (candidate: string, roots = [resources]) => {
      const { binding } = electronBinding();
      narrowAsarSplitPath(binding, roots, 'win32');
      return binding.splitPath(candidate).isAsar;
    };

    it.each([
      ['as fs and process.resourcesPath spell it', String.raw`C:\Program Files\Pane\resources\app.asar\main\dist\index.js`],
      // What Node's module loader asks about: without this a packaged Pane cannot load its own code.
      ['in the extended-length form', String.raw`\\?\C:\Program Files\Pane\resources\app.asar\main\dist\index.js`],
      ['with another drive-letter and folder case', String.raw`c:\PROGRAM FILES\pane\Resources\app.asar\package.json`],
      ['in the extended-length form with another case', String.raw`\\?\c:\program files\pane\resources\app.asar\package.json`],
      ['with forward slashes', 'C:/Program Files/Pane/resources/app.asar/package.json'],
      ['as the archive itself', String.raw`\\?\C:\Program Files\Pane\resources\app.asar`],
    ])('%s', (_form, candidate) => {
      expect(owned(candidate)).toBe(true);
    });

    it('on a network share, plain and extended (UNC)', () => {
      const share = String.raw`\\fileserver\apps\Pane\resources`;
      expect(owned(String.raw`\\fileserver\apps\Pane\resources\app.asar\main.js`, [share])).toBe(true);
      expect(owned(String.raw`\\?\UNC\fileserver\apps\Pane\resources\app.asar\main.js`, [share])).toBe(true);
      expect(owned(String.raw`\\?\UNC\fileserver\apps\Other\resources\app.asar\main.js`, [share])).toBe(false);
    });

    it('by its real path when the install folder is reached through a link', () => {
      const viaRealPath = String.raw`\\?\D:\apps\Pane-2.4.266\resources\app.asar\main\dist\index.js`;
      expect(owned(viaRealPath)).toBe(false);
      expect(owned(viaRealPath, [resources, realResources])).toBe(true);
    });

    it.each([
      ['a worktree\'s dependency', String.raw`C:\repos\app\worktrees\feature\node_modules\electron\dist\resources\default_app.asar`],
      ['the same in the extended-length form', String.raw`\\?\C:\repos\app\worktrees\feature\node_modules\electron\dist\resources\default_app.asar`],
      ['a sibling folder that starts with the same name', String.raw`\\?\C:\Program Files\Pane\resources-old\app.asar\main.js`],
    ])('still leaves %s alone', (_what, candidate) => {
      expect(owned(candidate)).toBe(false);
    });
  });

  it('does nothing outside Electron', () => {
    expect(installAsarGuard()).toBe('not-electron');
  });
});
