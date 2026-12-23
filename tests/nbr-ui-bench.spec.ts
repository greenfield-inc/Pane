import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import { dropRemoteConnection, openConnectedRemotePwa, restoreRemoteConnection } from './remotePwaMock';

interface FrameMetrics {
  samples: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  stallsOver18ms: number;
  stallsOver20ms: number;
  stallsOver33ms: number;
  longTasksOver50ms: number;
  maxLongTaskMs: number;
  domMutations: number;
}

interface InvokeStats {
  count: number;
  txBytes: number;
  rxBytes: number;
  byChannel: Record<string, number>;
}

interface BenchGitStatus {
  state: string;
  ahead: number;
  behind: number;
  hasUncommittedChanges: boolean;
  filesChanged: number;
  additions: number;
  deletions: number;
}

const FRAME_SAMPLER_INIT = () => {
  const deltas: number[] = [];
  const longTasks: number[] = [];
  const state = {
    active: false,
    rafId: 0,
    lastTs: 0,
    deltas,
    longTasks,
    mutations: 0,
  };

  const observer = new PerformanceObserver((list) => {
    if (!state.active) return;
    for (const entry of list.getEntries()) {
      state.longTasks.push(entry.duration);
    }
  });
  try {
    observer.observe({ type: 'longtask', buffered: false });
  } catch {
    // longtask may not be available in all contexts
  }

  let mutationObserver: MutationObserver | null = null;

  const tick = (now: number) => {
    if (!state.active) return;
    if (state.lastTs > 0) {
      state.deltas.push(now - state.lastTs);
    }
    state.lastTs = now;
    state.rafId = requestAnimationFrame(tick);
  };

  Object.assign(window, {
    __nbrStartFrameSample: () => {
      state.active = true;
      state.lastTs = 0;
      state.deltas = [];
      state.longTasks = [];
      state.mutations = 0;
      mutationObserver?.disconnect();
      mutationObserver = new MutationObserver((records) => {
        if (state.active) state.mutations += records.length;
      });
      if (document.body) {
        mutationObserver.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
      }
      state.rafId = requestAnimationFrame(tick);
    },
    __nbrStopFrameSample: () => {
      state.active = false;
      cancelAnimationFrame(state.rafId);
      mutationObserver?.disconnect();
      const sorted = [...state.deltas].sort((a, b) => a - b);
      const pct = (p: number) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]);
      return {
        samples: sorted.length,
        p50Ms: Number(pct(0.5).toFixed(2)),
        p95Ms: Number(pct(0.95).toFixed(2)),
        maxMs: Number((sorted.at(-1) ?? 0).toFixed(2)),
        stallsOver18ms: sorted.filter((d) => d > 18).length,
        stallsOver20ms: sorted.filter((d) => d > 20).length,
        stallsOver33ms: sorted.filter((d) => d > 33.4).length,
        longTasksOver50ms: state.longTasks.length,
        maxLongTaskMs: Number(Math.max(0, ...state.longTasks).toFixed(2)),
        domMutations: state.mutations,
      };
    },
  });
};

async function measureFrames<T>(page: Page, action: () => Promise<T>): Promise<{ result: T; metrics: FrameMetrics }> {
  await page.evaluate(() => {
    // SAFETY: `FRAME_SAMPLER_INIT` installs `__nbrStartFrameSample` via `addInitScript` before navigation.
    (window as typeof window & { __nbrStartFrameSample: () => void }).__nbrStartFrameSample();
  });
  const result = await action();
  // Let pending paints/callbacks flush for 120ms so stalls caused by the action are captured
  await page.waitForTimeout(120);
  const metrics = await page.evaluate(() => (
    // SAFETY: `FRAME_SAMPLER_INIT` installs `__nbrStopFrameSample` via `addInitScript` before navigation.
    (window as typeof window & { __nbrStopFrameSample: () => FrameMetrics }).__nbrStopFrameSample()
  ));
  return { result, metrics };
}

test.describe.configure({ mode: 'serial' });

test.describe('NBR UI & Mobile Latency Benchmark', () => {
  test('remote PWA (mobile 390x844): streaming, reconnect, pane switch & viewport scroll', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await page.addInitScript(FRAME_SAMPLER_INIT);

    // Track every remote /invoke call, channel count, and raw JSON bytes
    const invokeStats: InvokeStats = {
      count: 0,
      txBytes: 0,
      rxBytes: 0,
      byChannel: {},
    };
    const resetInvokeStats = () => {
      invokeStats.count = 0;
      invokeStats.txBytes = 0;
      invokeStats.rxBytes = 0;
      invokeStats.byChannel = {};
    };

    const sessionNames = Array.from({ length: 24 }, (_, i) => `pane-feature-${i + 1}`);
    const orchestrationSessionNames = Array.from({ length: 10 }, (_, i) => `Session workstream ${i + 1}`);
    await openConnectedRemotePwa(page, { sessionNames, orchestrationSessionNames });
    await expect(page.getByRole('button', { name: 'Open remote panes' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('tab', { name: 'claude' })).toBeVisible({ timeout: 10_000 });

    // Intercept network traffic counts at Playwright level via request/response listeners
    page.on('request', (req) => {
      if (!req.url().includes('/invoke')) return;
      const body = req.postData() ?? '';
      invokeStats.count += 1;
      invokeStats.txBytes += Buffer.byteLength(body, 'utf8');
      try {
        // SAFETY: `/invoke` POST requests always serialize a JSON envelope with an optional `channel` string.
        const parsed = JSON.parse(body) as { channel?: string };
        const ch = parsed.channel ?? 'unknown';
        invokeStats.byChannel[ch] = (invokeStats.byChannel[ch] ?? 0) + 1;
      } catch {
        // ignore
      }
    });
    page.on('response', async (res) => {
      if (!res.url().includes('/invoke')) return;
      try {
        const buf = await res.body();
        invokeStats.rxBytes += buf.byteLength;
      } catch {
        // ignore
      }
    });

    // 1. Active streaming burst: 60 terminal chunks + 6 session:updated + 6 heartbeats
    resetInvokeStats();
    const { metrics: streamingFrames } = await measureFrames(page, async () => {
      await page.evaluate(async () => {
        // SAFETY: `openConnectedRemotePwa` installs `__paneRemoteEmit` on `window`.
        const emit = (window as typeof window & {
          __paneRemoteEmit?: (channel: string, args: unknown[]) => void;
        }).__paneRemoteEmit;
        if (!emit) throw new Error('__paneRemoteEmit not installed');

        for (let i = 0; i < 60; i += 1) {
          const now = new Date(1_700_000_000_000 + i * 25).toISOString();
          emit('terminal:output', [{
            sessionId: 'anim-remote-0',
            panelId: 'anim-panel-0',
            output: `\x1b[32m[${i}]\x1b[0m compiling workspace chunk ${i}...\r\n`,
          }]);
          if (i % 10 === 0) {
            emit('session:updated', [{
              id: 'anim-remote-0',
              name: 'pane-feature-1',
              worktreePath: '/Users/dev/pane/worktrees/0',
              prompt: 'evidence fixture',
              status: 'running',
              createdAt: new Date(0).toISOString(),
              lastActivity: now,
              output: [],
              jsonMessages: [],
              isRunning: true,
              permissionMode: 'ignore',
              projectId: 1,
              isFavorite: false,
              toolType: 'none',
              archived: false,
              displayOrder: 0,
            }]);
          }
          await new Promise((r) => setTimeout(r, 16));
        }
      });
    });
    const streamingRpc = { ...invokeStats, byChannel: { ...invokeStats.byChannel } };

    // 2. Reconnect storm (drop + restore)
    resetInvokeStats();
    const { metrics: reconnectFrames } = await measureFrames(page, async () => {
      await dropRemoteConnection(page);
      await page.waitForTimeout(150);
      await restoreRemoteConnection(page);
      await page.waitForTimeout(300);
    });
    const reconnectRpc = { ...invokeStats, byChannel: { ...invokeStats.byChannel } };

    // 3. Pane switches x4
    resetInvokeStats();
    const { metrics: paneSwitchFrames } = await measureFrames(page, async () => {
      for (let i = 1; i <= 4; i += 1) {
        await page.getByRole('button', { name: 'Open remote panes' }).tap();
        const btn = page.getByRole('button', { name: `pane-feature-${i + 1}`, exact: true });
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.tap();
        await page.waitForTimeout(80);
      }
    });
    const paneSwitchRpc = { ...invokeStats, byChannel: { ...invokeStats.byChannel } };

    // 4. Visual viewport scroll events (20 rapid mobile keyboard/scroll ticks)
    resetInvokeStats();
    const { metrics: viewportScrollFrames } = await measureFrames(page, async () => {
      await page.evaluate(async () => {
        for (let i = 0; i < 20; i += 1) {
          window.visualViewport?.dispatchEvent(new Event('scroll'));
          await new Promise((r) => setTimeout(r, 16));
        }
      });
    });
    const viewportScrollRpc = { ...invokeStats, byChannel: { ...invokeStats.byChannel } };

    console.log(`NBR_MOBILE_PWA_BENCH_JSON=${JSON.stringify({
      streamingFrames,
      streamingRpc,
      reconnectFrames,
      reconnectRpc,
      paneSwitchFrames,
      paneSwitchRpc,
      viewportScrollFrames,
      viewportScrollRpc,
    })}`);

    await context.close();
  });

  test('desktop (1280x800): 48-pane switch + agent status bursts + 300-turn chat scroll', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.addInitScript(FRAME_SAMPLER_INIT);

    const iso = new Date(0).toISOString();
    const projects = Array.from({ length: 8 }, (_, p) => ({
      id: p + 1,
      name: `org/repo-${p + 1}`,
      path: `/tmp/repo-${p + 1}`,
      active: p === 0,
      created_at: iso,
      updated_at: iso,
    }));
    const sessions = projects.flatMap((proj, p) =>
      Array.from({ length: 6 }, (_, s) => ({
        id: `desk-pane-${p}-${s}`,
        name: `repo-${p + 1}-feature-${s + 1}`,
        worktreePath: `/tmp/repo-${p + 1}/wt/${s}`,
        prompt: 'bench fixture',
        status: s === 0 ? 'running' : 'stopped',
        createdAt: iso,
        lastActivity: iso,
        output: [],
        jsonMessages: [],
        isRunning: s === 0,
        permissionMode: 'ignore',
        projectId: proj.id,
        displayOrder: s,
        isFavorite: s === 0 && p < 2,
        toolType: 'none',
        archived: false,
      })),
    );

    await installElectronApiMock(page, {
      platform: 'darwin',
      analyticsConsentShown: true,
      initialProjects: projects,
      initialSessions: sessions,
      initialUiState: { expandedProjects: projects.map((p) => p.id) },
      activeProjectId: projects[0].id,
    });
    await gotoApp(page);
    await expect(page.locator('[data-testid="sidebar"]').first()).toBeVisible({ timeout: 20_000 });

    const { metrics: desktopSwitchFrames } = await measureFrames(page, async () => {
      for (let i = 0; i < 5; i += 1) {
        await page.getByRole('button', { name: `repo-1-feature-${i + 1}`, exact: true }).first().click();
        await page.waitForTimeout(50);
      }
    });

    const { metrics: desktopBurstFrames } = await measureFrames(page, async () => {
      await page.evaluate(async () => {
        // SAFETY: `installElectronApiMock` installs `__paneTestElectronMock` on `window`.
        const mock = (window as typeof window & {
          __paneTestElectronMock: {
            emitGitStatusUpdated: (sessionId: string, gitStatus: BenchGitStatus) => void;
          };
        }).__paneTestElectronMock;
        for (let i = 0; i < 30; i += 1) {
          mock.emitGitStatusUpdated(`desk-pane-${i % 8}-${i % 6}`, {
            state: 'modified',
            ahead: i % 5,
            behind: 0,
            hasUncommittedChanges: true,
            filesChanged: i + 1,
            additions: (i + 1) * 10,
            deletions: i * 3,
          });
          await new Promise((r) => setTimeout(r, 16));
        }
      });
    });

    // Long ChatTab scroll benchmark (300 turns)
    const chatPage = await context.newPage();
    await chatPage.addInitScript(FRAME_SAMPLER_INIT);
    const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');
    await chatPage.route('**/chat-tab-composer.html*', (route) => route.fulfill({
      contentType: 'text/html',
      body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>`,
    }));
    await chatPage.goto('/chat-tab-composer.html?labels=opus&width=720&turns=300');
    await expect(chatPage.getByText('Reply 299:', { exact: false })).toBeInViewport({ timeout: 20_000 });

    const { metrics: chatScrollFrames } = await measureFrames(chatPage, async () => {
      const vp = chatPage.getByRole('region', { name: 'Conversation messages' });
      for (let step = 0; step < 20; step += 1) {
        await vp.evaluate((el) => { el.scrollTop = Math.max(0, el.scrollTop - 350); });
        await chatPage.waitForTimeout(20);
      }
    });

    console.log(`NBR_DESKTOP_BENCH_JSON=${JSON.stringify({
      desktopSwitchFrames,
      desktopBurstFrames,
      chatScrollFrames,
    })}`);

    await context.close();
  });
});
