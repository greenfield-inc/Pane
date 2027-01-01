import { execFileSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import { claudeResumeBase } from './agentIdentity';
import { projectDirectories } from '../projectDirectories';
import { terminalFolderAccess, withSessionFolderAccess } from './sessionFolderAccess';

const claude = { title: 'Claude Code', command: 'claude --dangerously-skip-permissions', agent: 'claude' as const };
const folder = "/Users/me/.pane/sessions/it's-1";

describe('project folder access', async () => {
  const folders = await projectDirectories([
    { path: 'C:\\My Files\\reference' },
    { path: "/home/me/it's shared", editable: true },
    { path: "\\\\wsl.localhost\\Ubuntu\\home\\me\\it's shared", editable: true },
  ], { wsl_enabled: true, wsl_distribution: 'Ubuntu' });

  it('preserves trailing spaces in POSIX grants and rejects a literal backslash before launch', async () => {
    const project = { wsl_enabled: true, wsl_distribution: 'Ubuntu' };
    const paths = await projectDirectories([{ path: '/shared/lib ', editable: true }], project);
    expect(terminalFolderAccess('codex', 'codex', 'codex', paths, 'bash', true).command).toBe("codex --add-dir '/shared/lib '");
    await expect(projectDirectories([{ path: '/shared/a\\b' }], project)).rejects.toThrow('backslashes');
  });

  it('passes only writable roots to a WSL terminal and leaves the launch prompt last', () => {
    const command = terminalFolderAccess('codex', 'codex --yolo', "codex --yolo 'go'", folders, 'powershell', true).command;
    expect(command).toBe("codex --add-dir '/home/me/it'\\''s shared' --yolo 'go'");
  });

  it('uses WSL paths and one settings argument including a deny rule only for read-only roots', () => {
    const { command } = terminalFolderAccess('claude', 'claude', "claude --session-id id 'go'", folders, 'powershell', true);
    expect(command).toBe("claude --settings '{\"permissions\":{\"additionalDirectories\":[\"/mnt/c/My Files/reference\",\"/home/me/it'\\''s shared\"],\"deny\":[\"Edit(//mnt/c/My Files/reference/**)\"]}}' --session-id id 'go'");
  });

  it('quotes a Windows working directory for PowerShell and uses drive paths in edit rules', () => {
    const paths = [{ path: "C:\\team's lib", editable: true }, { path: 'D:\\Source Files', editable: false }];
    expect(terminalFolderAccess('codex', 'codex', 'codex resume', paths, 'pwsh', false).command)
      .toBe("codex --add-dir 'C:\\team''s lib' resume");
    expect(terminalFolderAccess('claude', 'claude', 'claude', paths, 'pwsh', false).settings?.permissions.deny)
      .toEqual(['Edit(//d/Source Files/**)']);
  });
});

describe('Session folder access', () => {
  it.skipIf(process.platform === 'win32')('gives the built-in Claude template one --settings value that reads but does not edit the folder', () => {
    const { command } = withSessionFolderAccess(claude, folder, 'darwin');
    // The words a POSIX shell passes to the program.
    const tokens = execFileSync('/bin/sh', ['-c', `words() { for word; do printf '%s\\0' "$word"; done; }; words ${command}`], { encoding: 'utf8' })
      .split('\0').slice(0, -1);

    expect(tokens.slice(0, 3)).toEqual(['claude', '--dangerously-skip-permissions', '--settings']);
    expect(JSON.parse(tokens[3] ?? '')).toEqual({
      permissions: {
        additionalDirectories: [folder],
        deny: [`Edit(/${folder}/**)`],
      },
    });
    expect(tokens).toHaveLength(4);
    // Resume drops the launch prompt and keeps the flag: --settings is an operand claudeResumeBase knows.
    expect(claudeResumeBase(`${command} 'Read and follow brief.md'`)).toBe(command);
  });

  it('leaves Codex, wrappers, custom commands and Windows launches unchanged', () => {
    const codex = { title: 'Codex', command: 'codex --yolo', agent: 'codex' as const };
    const wrapped = { ...claude, command: 'agent-farm run claude', launchMode: 'wrapped' as const };
    const custom = { ...claude, command: 'claude --model opus' };

    for (const tool of [codex, wrapped, custom]) expect(withSessionFolderAccess(tool, folder, 'darwin')).toBe(tool);
    expect(withSessionFolderAccess(claude, folder, 'win32')).toBe(claude);
  });
});
