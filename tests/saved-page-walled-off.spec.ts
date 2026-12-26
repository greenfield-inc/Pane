import { expect, test } from '@playwright/test';
import { withSummaryPolicy } from '../shared/utils/summaryPolicy';
import { APPROVAL_PAGE_HOST_CHANNEL, APPROVAL_PAGE_HOVER_CHANNEL, APPROVAL_PAGE_PARTITION } from '../shared/types/approvalPage';
import { clickInApprovalPage, inApprovalPage } from './approvalPageGuest';
import { dismissDialogs, isolatedPane, launchIsolated } from './isolatedPane';

/**
 * A page saved to Pane Cloud, in the real <webview> (tests/pane-cloud.spec.ts has the rest, with a stand-in):
 * its scripts don't run, it can't leave, its links are reported, and one that takes very long to draw leaves Pane's window drawing.
 */
const layers = Array.from({ length: 7 }, (_, depth) => `<g id="a${depth + 1}">${`<use href="#a${depth}" x="1"/>`.repeat(10)}</g>`).join('');
const SLOW = `<svg width="300" height="200"><defs><g id="a0"><rect width="9" height="9"/></g>${layers}</defs><use href="#a7"/></svg>`;

test('a saved page is walled off, scripts off, and drawn outside Pane’s window', async ({ baseURL }) => {
  test.setTimeout(3 * 60_000);
  const { app, page } = await launchIsolated(isolatedPane('saved-page', { PANE_DISABLE_TAILSCALE: '1' }), baseURL);
  try {
    await dismissDialogs(page);
    const show = (html: string) => page.evaluate(async ([saved, partition]) => {
      document.getElementById('saved-page')?.remove();
      const view = document.createElement('webview');
      const heard: unknown[] = [];
      view.id = 'saved-page';
      view.style.cssText = 'position:fixed;inset:80px;z-index:9999';
      view.setAttribute('partition', partition);
      view.setAttribute('src', await window.electronAPI.approvalPages!.register(saved));
      view.addEventListener('ipc-message', event => heard.push([event.channel, event.args[0]]));
      Object.assign(window, { heard });
      document.body.append(view);
    }, [withSummaryPolicy(html), APPROVAL_PAGE_PARTITION] as const);

    await show('<meta http-equiv="refresh" content="0;url=https://outside.example/"><h1>Saved</h1><a id="out" href="https://outside.example/">Out</a><script>document.querySelector("h1").textContent = "ran"</script>');
    await expect.poll(() => inApprovalPage<string>(app, 'document.querySelector("h1").textContent').catch(() => ''), { timeout: 30_000 }).toBe('Saved');
    // It sends itself elsewhere, and stays.
    await page.waitForTimeout(1000);
    expect(await inApprovalPage<string>(app, 'location.protocol')).toBe('pane-page:');
    await clickInApprovalPage(app, '#out');
    // SAFETY: show() put it there.
    await expect.poll(() => page.evaluate(() => (window as Window & { heard?: unknown[] }).heard)).toEqual(expect.arrayContaining([
      [APPROVAL_PAGE_HOVER_CHANNEL, expect.objectContaining({ url: 'https://outside.example/' })],
      [APPROVAL_PAGE_HOST_CHANNEL, expect.objectContaining({ kind: 'open-link', url: 'https://outside.example/' })],
    ]));

    await show(SLOW);
    const longestWait = await page.evaluate(async () => {
      let longest = 0;
      let last = performance.now();
      for (const end = last + 8000; last < end;) {
        await new Promise(requestAnimationFrame);
        longest = Math.max(longest, performance.now() - last);
        last = performance.now();
      }
      document.getElementById('saved-page')?.remove();
      return longest;
    });
    expect(longestWait).toBeLessThan(3000);
  } finally {
    await app.close();
  }
});
