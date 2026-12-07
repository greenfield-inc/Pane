import { expect, test } from '@playwright/test';

// A Session orchestrator's one-line message rows (frontend/renderer-tests/agent-message-rows.tsx):
// at any width the state is whole, nothing spills out of the chat, and a reply's row jumps to its message.
for (const width of [760, 380, 300]) {
  test(`every row shows its whole state in a ${width}px chat`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/renderer-tests/agent-message-rows.html');
    const rows = page.locator('[data-testid="agent-message-card"][data-collapsed="true"]');
    await expect(rows).toHaveCount(6);
    const clipped = await page.evaluate(() => {
      const column = document.querySelector('[data-testid=rows]')!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>('.chat-agent-compact .chat-agent-pill, .chat-agent-compact .chat-agent-ref, .chat-agent-jump')].flatMap(element => {
        const box = element.getBoundingClientRect();
        const cut = element.scrollWidth > element.clientWidth + 1 && !element.classList.contains('chat-agent-jump');
        return cut || box.left < column.left - 1 || box.right > column.right + 1 ? [`${element.className}: ${element.textContent}`] : [];
      });
    });
    expect(clipped).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByText('Waiting for reply').first()).toBeVisible();
    await expect(page.getByText('Not delivered')).toBeVisible();
  });
}

test('a row opens its card, and the reply\'s row jumps to the message it answers', async ({ page }) => {
  await page.goto('/renderer-tests/agent-message-rows.html');
  const jump = page.getByRole('button', { name: /keyboard-input-research replied to M-1 above/ });
  await expect(jump).toContainText('Three findings so far');
  await jump.click();
  const card = page.locator('[data-testid="agent-message-card"][data-ref="M-1"]');
  await expect(card).not.toHaveAttribute('data-collapsed', 'true');
  await expect(card).toBeFocused();
  await page.getByRole('button', { name: 'Show message M-7' }).click();
  await expect(page.getByRole('button', { name: 'Collapse message M-7' })).toHaveAttribute('aria-expanded', 'true');
});
