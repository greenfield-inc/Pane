import { describe, expect, it } from 'vitest';
import type { EnvTag, ProcessRow } from './processAttribution';
import { tabLeftovers } from './tabLeftovers';

const AGENT_START = Date.UTC(2026, 11, 26, 23, 0);

/** A process that started `seconds` after the agent did. */
function row(pid: number, ppid: number, name: string, seconds: number, extra: Partial<ProcessRow> = {}): ProcessRow {
  return { pid, ppid, name, started: `${seconds}`, startedAt: AGENT_START + seconds * 1000, rssKB: 10 * 1024, cpuSeconds: 0, ...extra };
}

/** A Claude tab as macOS lists it: the shell, the agent, the helpers it started with itself, and `runpane report`. */
const CLAUDE_TAB = [
  row(100, 1, '/bin/zsh', -1),
  row(110, 100, 'claude', 0, { rssKB: 430 * 1024 }),
  row(120, 110, 'npm', 12, { command: 'npm exec @playwright/mcp@latest' }),
  row(121, 120, 'node', 13, { command: 'node /Users/me/.npm/_npx/1/node_modules/.bin/playwright-mcp' }),
  row(130, 110, 'caffeinate', 1500, { command: 'caffeinate -i -t 300' }),
  row(900, 110, '/bin/zsh', 1800, { command: '/bin/zsh -c source snapshot.sh && eval runpane report' }),
  row(901, 900, 'node', 1801, { command: 'node /opt/homebrew/bin/runpane report --state done' }),
];

function leftovers(rows: ProcessRow[], escaped: Array<[number, EnvTag]> = [], callerPid = 901) {
  return tabLeftovers({ rows, commands: new Map(), roots: [{ pid: 100, sessionId: 'pane-1', panelId: 'tab-1' }], escaped: new Map(escaped), callerPid });
}

describe('tabLeftovers', () => {
  it('is empty for an agent with only its own helpers and the report it is running', () => {
    expect(leftovers(CLAUDE_TAB)).toEqual([]);
  });

  it('finds a command the agent still runs in the background, by the program and not the shell around it', () => {
    const found = leftovers([...CLAUDE_TAB,
      row(200, 110, '/bin/zsh', 600, { command: '/bin/zsh -c source snapshot.sh && eval pnpm dev' }),
      row(201, 200, 'node', 601, { command: 'node vite --port 5173', rssKB: 312 * 1024 }),
    ]);
    expect(found.map(({ pid, command, rssMB }) => ({ pid, command, rssMB }))).toEqual([{ pid: 201, command: 'node vite --port 5173', rssMB: 312 }]);
  });

  it('finds a program the agent runs with no shell around it, and lists the biggest first', () => {
    const found = leftovers([...CLAUDE_TAB,
      row(210, 110, 'python3', 700, { command: 'python3 -m http.server', rssKB: 20 * 1024 }),
      row(220, 110, '/bin/bash', 800, { command: '/bin/bash -lc while true; do :; done', rssKB: 2 * 1024 }),
      row(230, 110, 'node', 900, { command: 'node server.js', rssKB: 90 * 1024 }),
    ]);
    expect(found.map(proc => proc.pid)).toEqual([230, 210, 220]);
  });

  it('finds what left the tab, such as an emulator started with &, with everything under it', () => {
    const emulator = [row(300, 1, 'qemu-system-aarch64', 900, { command: 'qemu-system-aarch64 -avd Pixel_9', rssKB: 4096 * 1024 }), row(301, 300, 'crashpad_handler', 901, { rssKB: 5 * 1024 })];
    const found = leftovers([...CLAUDE_TAB, ...emulator], [[300, { sessionId: 'pane-1', panelId: 'tab-1' }]]);
    expect(found.map(proc => proc.pid)).toEqual([300, 301]);
  });

  it('leaves out an MCP server the agent reconnected later, but not one an earlier agent left behind', () => {
    const reconnected = row(400, 110, 'node', 1200, { command: 'node /opt/tools/linear-mcp/index.js' });
    expect(leftovers([...CLAUDE_TAB, reconnected])).toEqual([]);
    const orphan = { ...reconnected, ppid: 1 };
    expect(leftovers([...CLAUDE_TAB, orphan], [[400, { sessionId: 'pane-1', panelId: 'tab-1' }]]).map(proc => proc.pid)).toEqual([400]);
  });

  it('leaves out a language server the agent starts when it first opens a file of that language', () => {
    for (const command of ['/usr/bin/rust-analyzer', 'node /opt/pyright-langserver --stdio', 'gopls serve']) {
      expect(leftovers([...CLAUDE_TAB, row(410, 110, 'server', 1200, { command })]), command).toEqual([]);
    }
  });

  it('leaves out a daemon every tab shares, which the first tool to need it started here', () => {
    for (const command of ['adb -L tcp:5037 fork-server server --reply-fd 4', 'java -Xmx512m org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.1', 'gpg-agent --daemon']) {
      expect(leftovers([...CLAUDE_TAB, row(420, 1, 'daemon', 1200, { command })], [[420, { sessionId: 'pane-1', panelId: 'tab-1' }]]), command).toEqual([]);
    }
  });

  it('finds a job a tab with no agent runs from its shell, however soon it started', () => {
    const shell = [row(100, 1, '-zsh', 0), row(500, 100, 'node', 2, { command: 'node server.js' }), row(901, 100, 'node', 5, { command: 'node runpane report --state done' })];
    expect(leftovers(shell).map(proc => proc.pid)).toEqual([500]);
  });

  it('judges only what left the tab when the report comes from outside it', () => {
    const outside = [...CLAUDE_TAB, row(201, 110, 'node', 600, { command: 'node vite' }), row(950, 1, 'node', 1900)];
    expect(leftovers(outside, [], 950)).toEqual([]);
  });

  it('leaves out a process that has exited and waits to be collected', () => {
    expect(leftovers([...CLAUDE_TAB, row(600, 110, '<defunct>', 900, { rssKB: 0 })])).toEqual([]);
  });
});
