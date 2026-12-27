import { expect, test } from '@playwright/test';
import path from 'node:path';

interface FixtureLogEvent {
  sessionId: string;
  entry: { timestamp: string; level: 'info'; message: string };
}

const fixture = path.resolve('tests/fixtures/session-logs.tsx');

test('keeps live log history bounded while following the newest output', async ({ page }, testInfo) => {
  page.on('pageerror', error => { throw error; });
  // The fixture is a module Vite serves, loaded by a static script tag as index.html loads the app,
  // so Vite resolves its imports and the load event page.goto waits for comes after they have all
  // compiled. This page used to import '/node_modules/.vite/deps/react-dom_client.js' and the rest
  // with dynamic import(): on a cold Vite server (this test opening a CI shard) that file could
  // 404 before the dependency optimizer had registered it, and the compile of index.css ran
  // against the 5 s assertion timeout below instead of the navigation.
  await page.route('**/__session_logs_fixture', route => route.fulfill({
    contentType: 'text/html',
    body: `<html class="dark"><head><meta charset="UTF-8"></head><body><div id="logs" style="height:600px"></div><script type="module">
      import RefreshRuntime from '/@react-refresh';
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      window.electronAPI = {
        sessions: { getLogs: async () => ({ success: true, data: window.savedLogs ?? [] }) },
        events: {
          onSessionLog: callback => { window.emitLog = callback; return () => { window.emitLog = undefined; }; },
          onSessionLogsCleared: callback => { window.clearLogs = callback; return () => {}; }
        }
      };
    </script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>`,
  }));
  await page.goto('/__session_logs_fixture');
  await expect(page.getByText('No logs available')).toBeVisible();
  await page.evaluate(() => {
    for (let index = 0; index < 1002; index++) {
      // SAFETY: The isolated page fixture supplies this event entry point.
      (window as typeof window & { emitLog: (data: FixtureLogEvent) => void }).emitLog({
        sessionId: 'logs-test', entry: { timestamp: '2026-01-01T00:00:00Z', level: 'info', message: `line ${index}` },
      });
    }
  });
  await expect(page.locator('.log-line')).toHaveCount(1000);
  await expect(page.locator('.log-line').first()).toHaveText('line 2');
  await expect(page.locator('.log-line').last()).toHaveText('line 1001');
  const drawn = await page.locator('.log-line').last().evaluateHandle(line => line.firstChild);
  await page.evaluate(() => {
    // SAFETY: The isolated fixture supplies the preload event entry point.
    (window as typeof window & { emitLog: (data: FixtureLogEvent) => void }).emitLog({
      sessionId: 'logs-test', entry: { timestamp: '2026-01-01T00:00:00Z', level: 'info', message: 'line 1002' },
    });
  });
  await expect(page.locator('.log-line').last()).toHaveText('line 1002');
  await expect(page.locator('.log-line').last()).toBeInViewport({ ratio: 1 });
  // Dropping the oldest line leaves the others as they were drawn, text and all.
  expect(await drawn.evaluate(text => text?.isConnected && text.textContent)).toBe('line 1001');
  // Dropping a line costs style work that grows with the lines under its parent, so only few share one.
  expect(await page.locator('.log-line').first().evaluate(line => line.parentElement?.childElementCount)).toBeLessThanOrEqual(100);
  // Filtered and back, the lines are in the same order.
  const lines = await page.locator('.log-line').allTextContents();
  await page.getByPlaceholder('Filter logs...').fill('line 99');
  await expect(page.locator('.log-line')).toHaveCount(11);
  await page.getByPlaceholder('Filter logs...').fill('');
  await expect(page.locator('.log-line')).toHaveCount(1000);
  expect(await page.locator('.log-line').allTextContents()).toEqual(lines);
  await page.screenshot({ path: testInfo.outputPath('bounded-live-logs.png') });

  await page.evaluate(() => {
    // SAFETY: These entry points model the preload event subscription in the isolated fixture.
    const events = window as typeof window & { clearLogs: (data: { sessionId: string }) => void; emitLog: (data: FixtureLogEvent) => void };
    events.clearLogs({ sessionId: 'logs-test' });
    for (const message of ['a'.repeat(600000), 'b'.repeat(600000)]) {
      events.emitLog({ sessionId: 'logs-test', entry: { timestamp: '2026-01-01T00:00:00Z', level: 'info', message } });
    }
  });
  await expect(page.locator('.log-line')).toHaveCount(1);
  expect(await page.locator('.log-line').textContent()).toBe('b'.repeat(600000));

  // Out of view it follows no new lines but still hears that they were cleared; back in view it shows
  // what the main process kept.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('show-logs', { detail: false })));
  // SAFETY: The fixture page sets this entry point and removes it when the view stops listening.
  await page.waitForFunction(() => (window as typeof window & { emitLog?: unknown }).emitLog === undefined);
  // SAFETY: The fixture page keeps the callback that hears about cleared lines.
  await page.evaluate(() => (window as typeof window & { clearLogs: (data: { sessionId: string }) => void }).clearLogs({ sessionId: 'logs-test' }));
  await expect(page.locator('.log-line')).toHaveCount(0);
  await page.evaluate(() => {
    // SAFETY: The fixture page returns this list as what the main process kept.
    (window as typeof window & { savedLogs: FixtureLogEvent['entry'][] }).savedLogs = [{ timestamp: '2026-01-01T00:00:00Z', level: 'info', message: 'printed meanwhile' }];
    window.dispatchEvent(new CustomEvent('show-logs', { detail: true }));
  });
  await expect(page.locator('.log-line')).toHaveText(['printed meanwhile']);
});
