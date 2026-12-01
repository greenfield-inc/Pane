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

  it('does nothing outside Electron', () => {
    expect(installAsarGuard()).toBe('not-electron');
  });
});
