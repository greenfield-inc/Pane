import { spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import { ShellDetector } from './shellDetector';

describe('a PowerShell line run by `runpane run`', () => {
  it.runIf(process.platform === 'win32').each([
    ['cmd /c exit 7', 7],
    ['Get-Item C:\\no-such-item', 1],
    ['cmd /c exit 7; Get-Item C:\\no-such-item', 1],
    ['Get-Item C:\\no-such-item; cmd /c exit 7', 7],
    ['cmd /c exit 7 | Out-Host', 7],
    ['cmd /c exit 7; echo done', 0],
  ])('%s ends with status %i', (line, status) => {
    const { shell, args } = ShellDetector.getTabCommand(line, 'powershell');
    expect(spawnSync(shell, ['-NoProfile', ...args], { windowsHide: true }).status).toBe(status);
  }, 60_000);
});
