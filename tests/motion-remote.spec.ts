import { expect, test, type Locator } from '@playwright/test';
import { dropRemoteConnection, openConnectedRemotePwa, restoreRemoteConnection } from './remotePwaMock';

// Navigation and the joystick are instant. The terminal composer shares its
// press and menu feedback with chat unless the user requests reduced motion.

const PHONE = { width: 390, height: 844 };
const BROWSER_WINDOW = { width: 1100, height: 800 };

const readMotion = (element: Locator) => element.evaluate((node) => {
  const style = getComputedStyle(node);
  return {
    animation: style.animationName,
    transition: style.transitionDuration,
    transform: style.transform,
  };
});

test.describe('remote pwa motion', () => {
  test.use({ viewport: PHONE, hasTouch: true, reducedMotion: 'no-preference' });

  test('the create sheet and its scrim appear without animating', async ({ page }) => {
    await openConnectedRemotePwa(page);
    await page.getByRole('button', { name: 'Open remote panes' }).tap();
    await page.getByRole('button', { name: /New pane in/ }).tap();

    const sheet = page.locator('.pane-sheet');
    await expect(sheet).toBeVisible();
    expect((await readMotion(sheet)).animation).toBe('none');

    const scrim = page.locator('.pane-scrim');
    await expect(scrim).toBeVisible();
    expect((await readMotion(scrim)).animation).toBe('none');
  });

  test('the pane drawer appears without animating', async ({ page }) => {
    await openConnectedRemotePwa(page);
    await page.getByRole('button', { name: 'Open remote panes' }).tap();

    const drawer = page.locator('.pane-drawer');
    await expect(drawer).toBeVisible();
    expect((await readMotion(drawer)).animation).toBe('none');
  });

  test('Add tool stays instant while shortcuts open from their trigger', async ({ page }) => {
    await openConnectedRemotePwa(page);

    await page.getByRole('button', { name: 'Add tool' }).tap();
    const menu = page.getByRole('menu', { name: 'Add tool' });
    await expect(menu).toBeVisible();
    expect((await readMotion(menu)).animation).toBe('none');

    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Shortcuts' }).tap();
    const shortcuts = page.getByRole('dialog', { name: 'Terminal Shortcuts' });
    await expect(shortcuts).toBeVisible();
    await expect(shortcuts).toHaveCSS('animation-duration', '0.14s');
    await expect(shortcuts).toHaveCSS('animation-timing-function', 'cubic-bezier(0.22, 1, 0.36, 1)');
    // This menu opens above a left-aligned button at the bottom of the phone.
    const origin = await shortcuts.evaluate(node => getComputedStyle(node).transformOrigin);
    expect(origin).toBe(`0px ${await shortcuts.evaluate(node => node.offsetHeight)}px`);
  });

  test('terminal keys yield to a press and return to full size on release', async ({ page }) => {
    await openConnectedRemotePwa(page);

    const enter = page.getByRole('button', { name: 'Enter', exact: true });
    await enter.hover();
    await page.mouse.down();
    try {
      const duration = await enter.evaluate(node => {
        const style = getComputedStyle(node);
        return style.transitionDuration.split(', ')[style.transitionProperty.split(', ').indexOf('transform')];
      });
      expect(duration).toBe('0.09s');
      await expect.poll(() => enter.evaluate(node => new DOMMatrixReadOnly(getComputedStyle(node).transform).a)).toBeLessThan(1);
    } finally {
      await page.mouse.up();
    }
    await expect(enter).toHaveCSS('transform', 'none');
    await enter.tap();
    await expect(page.getByRole('tooltip')).toHaveCSS('animation-duration', '0.11s');
  });

  test('the panel tab does not cross-fade the switch', async ({ page }) => {
    await openConnectedRemotePwa(page);

    // The selected tab is the receipt for the switch, so it has to be right on
    // the frame it was tapped.
    const tab = page.getByRole('tab', { name: 'shell' });
    await expect(tab).toBeVisible();
    expect((await readMotion(tab)).transition).toBe('0s');
  });

  test('the joystick never eases, dragged or released', async ({ page }) => {
    await openConnectedRemotePwa(page);

    const track = page.locator('input[aria-label="Terminal scroll direction and speed"]');
    const thumb = page.locator('.pane-joystick-return');
    await expect(thumb).toBeVisible();

    const box = await track.boundingBox();
    if (!box) throw new Error('joystick has no box');
    const centreX = box.x + box.width / 2;
    const centreY = box.y + box.height / 2;

    await page.mouse.move(centreX, centreY);
    await page.mouse.down();
    await page.mouse.move(centreX, centreY - 40);
    await page.waitForTimeout(50);
    expect((await readMotion(thumb)).transition).toBe('0s');

    await page.mouse.up();
    await page.waitForTimeout(50);
    expect((await readMotion(thumb)).transition).toBe('0s');
  });

  test('the status dot reaches only while it is actually reaching', async ({ page }) => {
    await openConnectedRemotePwa(page);
    // The header title is the open Pane; the host name leads the subtitle.
    await expect(page.getByText(/^MacBook Pro · /)).toBeVisible();

    // Connected is a settled state and stays still.
    await expect(page.locator('.pane-status-reaching')).toHaveCount(0);

    await dropRemoteConnection(page);

    // This is information, not decoration, so it is the one animation kept.
    const ring = page.locator('.pane-status-reaching');
    await expect(ring).toBeVisible();
    const motion = await ring.evaluate((element) => {
      const style = getComputedStyle(element);
      return { name: style.animationName, iterations: style.animationIterationCount };
    });
    expect(motion.name).toBe('pane-status-reaching');
    expect(motion.iterations).toBe('infinite');

    // And it stops once the host is found again, rather than becoming ambient.
    await restoreRemoteConnection(page);
    await expect(ring).toHaveCount(0);
  });

  test('reduced motion keeps keys, shortcuts, tips and the pane drawer instant', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openConnectedRemotePwa(page);

    const enter = page.getByRole('button', { name: 'Enter', exact: true });
    await enter.hover();
    await page.mouse.down();
    try {
      expect(await readMotion(enter)).toMatchObject({ transition: '0s', transform: 'none' });
    } finally {
      await page.mouse.up();
    }
    await enter.tap();
    await expect(page.getByRole('tooltip')).toHaveCSS('animation-name', 'none');
    await page.getByRole('button', { name: 'Shortcuts' }).tap();
    await expect(page.getByRole('dialog', { name: 'Terminal Shortcuts' })).toHaveCSS('animation-name', 'none');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Open remote panes' }).tap();
    const drawer = page.locator('.pane-drawer');
    await expect(drawer).toBeVisible();
    expect((await readMotion(drawer)).animation).toBe('none');
  });
});

test.describe('remote pwa motion in a browser window', () => {
  test.use({ viewport: BROWSER_WINDOW });

  test('the create sheet is a centred dialog above sm and does not animate', async ({ page }) => {
    await openConnectedRemotePwa(page);
    await page.getByRole('button', { name: /New pane in/ }).click();

    const sheet = page.locator('.pane-sheet');
    await expect(sheet).toBeVisible();
    expect((await readMotion(sheet)).animation).toBe('none');
  });
});
