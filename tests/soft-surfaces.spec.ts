import { expect, test, type Page } from '@playwright/test';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import type { JsonObject } from '../shared/validation/boundaryDecoder';

/**
 * Soft surfaces (T-160, Settings > Appearance): a shape and elevation layer over any theme. Off by
 * default, so today's look is unchanged; on, `soft-surfaces` sits on <html> and the tokens in
 * styles/tokens/softSurfaces.css take over (larger radii, pill buttons, an ink primary button).
 */

type ConfigMock = { getConfigUpdates(): JsonObject[] };
const configUpdates = (page: Page) => page.evaluate(() =>
  // SAFETY: installElectronApiMock adds this control before the app loads.
  (window as typeof window & { __paneTestElectronMock: ConfigMock }).__paneTestElectronMock.getConfigUpdates());

/** The corner a Tailwind radius class draws right now. */
const radius = (page: Page, className: string) => page.evaluate((name) => {
  const probe = document.createElement('div');
  probe.className = name;
  document.body.append(probe);
  const value = getComputedStyle(probe).borderTopLeftRadius;
  probe.remove();
  return value;
}, className);

/** The fill of a primary <Button> (its data-pane-part and data-variant, over bg-interactive). */
const primaryFill = (page: Page) => page.evaluate(() => {
  const probe = document.createElement('button');
  probe.dataset.panePart = 'button';
  probe.dataset.variant = 'primary';
  probe.className = 'bg-interactive';
  document.body.append(probe);
  const value = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return value;
});

async function openAppearance(page: Page, initialConfig: JsonObject = {}): Promise<void> {
  await installElectronApiMock(page, { initialConfig: { appearanceMode: 'fixed', theme: 'light', ...initialConfig } });
  await gotoApp(page);
  await expect(page.locator('[data-testid="sidebar"]').first()).toBeVisible({ timeout: 10_000 });
  const collapse = page.getByRole('button', { name: 'Collapse sidebar' });
  if (await collapse.isVisible().catch(() => false)) await collapse.click();
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Appearance', exact: true }).click();
}

// The light theme's blue primary and its text colour (colors.css, :root.light).
const BLUE = 'rgb(37, 99, 235)';
const INK = 'rgb(31, 35, 40)';

test('Soft surfaces is off by default, and turning it on reshapes the app at once and is saved', async ({ page }) => {
  await openAppearance(page);
  const html = page.locator('html');
  const toggle = page.locator('[data-setting-id="soft-surfaces"]').getByRole('switch', { name: 'Soft surfaces' });
  await expect(toggle).not.toBeChecked();
  await expect(html).not.toHaveClass(/\bsoft-surfaces\b/);
  // Off, everything is today's: Tailwind's own radii and a blue primary button.
  expect(await radius(page, 'rounded-md')).toBe('6px');
  expect(await radius(page, 'rounded-button')).toBe('4px');
  expect(await primaryFill(page)).toBe(BLUE);

  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(html).toHaveClass(/\bsoft-surfaces\b/);
  await expect(page.locator('body')).toHaveClass(/\bsoft-surfaces\b/);
  await expect.poll(() => configUpdates(page)).toContainEqual({ softSurfaces: true });
  expect(await page.evaluate(() => localStorage.getItem('soft-surfaces'))).toBe('true');
  // On: the larger radius scale, pill buttons, and the theme's ink as the primary fill.
  expect(await radius(page, 'rounded-md')).toBe('10px');
  expect(await radius(page, 'rounded-xl')).toBe('16px');
  expect(await radius(page, 'rounded-button')).toBe('9999px');
  expect(await primaryFill(page)).toBe(INK);

  await toggle.click();
  await expect(html).not.toHaveClass(/\bsoft-surfaces\b/);
  await expect.poll(() => configUpdates(page)).toContainEqual({ softSurfaces: false });
  expect(await primaryFill(page)).toBe(BLUE);
});

test('a saved Soft surfaces setting applies from launch', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('soft-surfaces', 'true'));
  await openAppearance(page, { softSurfaces: true });
  await expect(page.locator('html')).toHaveClass(/\bsoft-surfaces\b/);
  await expect(page.locator('[data-setting-id="soft-surfaces"]').getByRole('switch', { name: 'Soft surfaces' })).toBeChecked();
  expect(await radius(page, 'rounded-card')).toBe('16px');
});
