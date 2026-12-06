import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// The dock floats over the conversation (T-137): only the gaps between its components show the
// conversation, never a component. Every element in the dock that paints something (text, an icon,
// a border, a shadow or a background) must sit on an opaque component: itself or an ancestor inside
// the dock with a fully opaque background (or opaque ::before pill), at full opacity. A dock child
// added later without one fails here.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');

async function open(page: Page, query: string) {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/chat-tab-composer.html?${query}`);
  await expect(page.getByRole('toolbar', { name: 'Chat status' })).toBeVisible();
}
const width = () => test.info().project.name === 'phone' ? 360 : 960;

interface Problem { element: string; background: string }

/** Every painting element in the dock that no opaque component covers. */
function seeThrough(page: Page) {
  return page.locator('.chat-composer-footer').evaluate((footer) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    /** A computed colour's alpha, 0 to 1, whatever syntax it computes to (rgb, oklab, color()). */
    const alpha = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'rgba(0,0,0,0)';
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3] / 255;
    };
    const solid = (element: Element) => {
      const style = getComputedStyle(element);
      if (alpha(style.backgroundColor) === 1) return true;
      const before = getComputedStyle(element, '::before');
      return before.content !== 'none' && before.position === 'absolute' && alpha(before.backgroundColor) === 1;
    };
    /** Full opacity from the element up to the dock: a faded component lets the conversation through. */
    const unfaded = (element: Element) => {
      for (let at: Element | null = element; at && at !== footer; at = at.parentElement) if (getComputedStyle(at).opacity !== '1') return false;
      return true;
    };
    const covered = (element: Element) => {
      for (let at: Element | null = element; at && at !== footer; at = at.parentElement) if (solid(at) && unfaded(at)) return true;
      return false;
    };
    const paints = (element: Element) => {
      const style = getComputedStyle(element);
      if (element instanceof SVGElement) return element.tagName.toLowerCase() === 'svg';
      if (['IMG', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'CANVAS', 'VIDEO'].includes(element.tagName)) return true;
      if ([...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim())) return true;
      if (style.boxShadow !== 'none' || alpha(style.backgroundColor) > 0) return true;
      return (['Top', 'Right', 'Bottom', 'Left'] as const).some(side => parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== 'none' && alpha(style[`border${side}Color`]) > 0);
    };
    const describe = (element: Element) => {
      const id = element.getAttribute('data-testid');
      const classes = [...element.classList].slice(0, 3).join('.');
      return `${element.tagName.toLowerCase()}${id ? `[data-testid=${id}]` : ''}${classes ? `.${classes}` : ''} "${(element.textContent ?? '').trim().slice(0, 40)}"`;
    };
    let checked = 0;
    const problems: Problem[] = [];
    for (const element of footer.querySelectorAll('*')) {
      if (element.closest('svg') && element.tagName.toLowerCase() !== 'svg') continue;
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1 || !paints(element)) continue;
      checked++;
      if (!covered(element)) problems.push({ element: describe(element), background: getComputedStyle(element).backgroundColor });
    }
    return { checked, problems };
  });
}

for (const theme of ['light', 'dark']) {
  test(`every dock component is opaque, with the ready-again approval, cards, queue and status row (${theme})`, async ({ page }) => {
    await open(page, `approval=ready&permission=1&questions=1&queue=2&status=1&working=1&conversation=1&long=1&skills=1&theme=${theme}&width=${width()}`);
    const banner = page.getByTestId('session-approval-status');
    await expect(banner).toContainText('Updated · ready again');
    await expect(banner.getByRole('button', { name: 'Reopen' })).toBeVisible();
    await expect(page.getByTestId('session-approval-card')).toBeVisible();
    await expect(page.locator('.chat-composer-footer .chat-approval')).toBeVisible();
    await expect(page.locator('.chat-composer-footer .chat-question')).toBeVisible();
    await expect(page.locator('.chat-composer-footer .chat-queue li')).toHaveCount(2);
    // Scrolled up, Scroll to latest shows.
    await page.locator('.chat-viewport').evaluate(viewport => { viewport.scrollTop = 0; });
    await expect(page.getByRole('button', { name: 'Scroll to latest message' })).toBeEnabled();
    const { checked, problems } = await seeThrough(page);
    expect(checked, 'painting elements walked').toBeGreaterThan(40);
    expect(problems, 'dock elements the conversation shows through').toEqual([]);
  });

  // The status line's other tones: muted, warning and success.
  for (const [approval, kind] of [['reading', 'reading'], ['asking', 'asking'], ['taken', 'taken']]) {
    test(`the approval status line is opaque when ${approval} (${theme})`, async ({ page }) => {
      await open(page, `approval=${approval}&status=1&conversation=1&long=1&theme=${theme}&width=${width()}`);
      await expect(page.getByTestId('session-approval-status')).toHaveAttribute('data-kind', kind);
      const { problems } = await seeThrough(page);
      expect(problems, 'dock elements the conversation shows through').toEqual([]);
    });
  }

  test(`a dictation error is opaque over the conversation (review F-7) (${theme})`, async ({ page }) => {
    await open(page, `dictation=error&status=1&conversation=1&long=1&theme=${theme}&width=${width()}`);
    await expect(page.getByTestId('chat-dictation-note')).toBeVisible();
    expect((await seeThrough(page)).problems, 'with the dictation error').toEqual([]);
  });

  test(`the Clear confirmation is opaque (${theme})`, async ({ page }) => {
    await open(page, `status=1&working=1&conversation=1&long=1&theme=${theme}&width=${width()}`);
    // Clear conversation is in the context panel, which opens outside the dock.
    await page.locator('.chat-statusline .chat-status-item').first().click();
    await page.getByRole('button', { name: 'Clear conversation' }).click();
    await expect(page.locator('.chat-composer-footer').getByRole('alertdialog', { name: 'Clear the conversation?' })).toBeVisible();
    expect((await seeThrough(page)).problems, 'with the Clear confirmation').toEqual([]);
  });

  test(`the composer's / menu is opaque over the conversation (${theme})`, async ({ page }) => {
    await open(page, `status=1&conversation=1&long=1&skills=1&theme=${theme}&width=${width()}`);
    await page.getByRole('textbox', { name: 'Message Claude' }).fill('/');
    await expect(page.locator('.chat-composer-footer [role=listbox]')).toBeVisible();
    const { problems } = await seeThrough(page);
    expect(problems, 'dock elements the conversation shows through').toEqual([]);
  });
}
