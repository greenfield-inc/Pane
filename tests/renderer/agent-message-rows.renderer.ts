import { expect, test, type Page } from '@playwright/test';

// A Session orchestrator's one-line message rows and their groups (frontend/renderer-tests/agent-message-rows.tsx):
// at any width the state is whole and nothing spills out of the chat; a group's header counts what needs
// attention, remembers being closed, and a newer group follows it; the keyboard never loses its place.
const group = (page: Page, ref = 'M-1') => page.locator(`[data-testid="agent-message-group"][data-ref="${ref}"]`);
const head = (page: Page, ref = 'M-1') => group(page, ref).locator('.chat-agent-group-head');
const rows = (page: Page) => page.locator('[data-testid="agent-message-card"][data-collapsed="true"]');
const cut = (page: Page) => page.evaluate(() => {
  const column = document.querySelector('[data-testid=rows]')!.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>('.chat-agent-compact .chat-agent-pill, .chat-agent-compact .chat-agent-ref, .chat-agent-count, .chat-agent-jump')].flatMap(element => {
    const box = element.getBoundingClientRect();
    const clipped = element.scrollWidth > element.clientWidth + 1 && !element.classList.contains('chat-agent-jump');
    return clipped || box.left < column.left - 1 || box.right > column.right + 1 ? [`${element.className}: ${element.textContent}`] : [];
  });
});

// 240 px is narrower than any real chat: there a header's three counts can't share a line in any font, so they must wrap.
for (const width of [760, 380, 300, 240]) {
  test(`every row and header shows its whole state in a ${width}px chat, open and closed`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/renderer-tests/agent-message-rows.html');
    // Five in the first group, two in the newer one, and a worker's message outside any group.
    await expect(rows(page)).toHaveCount(8);
    expect(await cut(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByText('Waiting for reply').first()).toBeVisible();
    await expect(page.getByText('Not delivered', { exact: true })).toBeVisible();
    await head(page).click();
    await expect(head(page)).toContainText('5 messages');
    await expect(head(page).getByText('1 not delivered')).toBeVisible();
    await expect(head(page).getByText('2 waiting')).toBeVisible();
    await expect(head(page).getByText('1 sending')).toBeVisible();
    expect(await cut(page)).toEqual([]);
  });
}

test('a closed group is remembered across a reload, and the group already beside it stays as it was', async ({ page }) => {
  await page.goto('/renderer-tests/agent-message-rows.html');
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  await head(page).click();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(group(page).locator('[data-testid="agent-message-card"]')).toHaveCount(0);
  // The newer group was on screen when the first was closed: it is not a new group, and doesn't move.
  await expect(head(page, 'M-20')).toHaveAttribute('aria-expanded', 'true');
  await page.reload();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(head(page, 'M-20')).toHaveAttribute('aria-expanded', 'true');
});

test('a group that arrives after a choice starts the way the last one was left', async ({ page }) => {
  // The chat before its later turn sent anything: one group, which the person closes.
  await page.goto('/renderer-tests/agent-message-rows.html?until=first');
  await expect(head(page, 'M-20')).toHaveCount(0);
  await head(page).click();
  // The later turn sends two more: a new group, closed like the last one was left.
  await page.goto('/renderer-tests/agent-message-rows.html');
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(head(page, 'M-20')).toHaveAttribute('aria-expanded', 'false');
  await expect(head(page, 'M-20').getByText('2 waiting')).toBeVisible();
  // Opening it is its own choice, kept across a reload; the first stays closed.
  await head(page, 'M-20').click();
  await page.reload();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(head(page, 'M-20')).toHaveAttribute('aria-expanded', 'true');
});

test('the keyboard keeps its place: on the header, into an opened card, and back on its row', async ({ page }) => {
  await page.goto('/renderer-tests/agent-message-rows.html');
  await head(page).focus();
  await page.keyboard.press('Enter');
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(head(page)).toBeFocused();
  await page.keyboard.press('Enter');
  const row = page.getByRole('button', { name: 'Show message M-7' });
  await row.focus();
  await page.keyboard.press('Enter');
  const collapse = page.getByRole('button', { name: 'Collapse message M-7' });
  await expect(collapse).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Show message M-7' })).toBeFocused();
});

test('Copy shows beside a row on hover and on focus, and not otherwise', async ({ page }) => {
  await page.goto('/renderer-tests/agent-message-rows.html');
  const card = page.locator('[data-testid="agent-message-card"][data-ref="M-7"]');
  const copy = card.getByRole('button', { name: 'Copy message' });
  await page.mouse.move(0, 0);
  await expect(copy).toHaveCSS('opacity', '0');
  await card.hover();
  await expect(copy).toHaveCSS('opacity', '1');
  await page.mouse.move(0, 0);
  await copy.focus();
  await expect(copy).toHaveCSS('opacity', '1');
});

test('the reply\'s row opens a closed group and the message it answers, and brings it into view', async ({ page }) => {
  await page.goto('/renderer-tests/agent-message-rows.html');
  await head(page).click();
  const card = page.locator('[data-testid="agent-message-card"][data-ref="M-1"]');
  await expect(card).toHaveCount(0);
  const jump = page.getByRole('button', { name: /keyboard-input-research replied to M-1 above/ });
  await expect(jump).toContainText('Three findings so far');
  await jump.click();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(card).not.toHaveAttribute('data-collapsed', 'true');
  await expect(card).toBeInViewport();
  await expect(card).toBeFocused();});

test('the reply\'s jump opens only its own group: a newer closed group and the default for new ones stay', async ({ page }) => {
  // Before the later turn: the person closes the one group, so new groups start closed.
  await page.goto('/renderer-tests/agent-message-rows.html?until=first');
  await head(page).click();
  await page.goto('/renderer-tests/agent-message-rows.html');
  await expect(head(page, 'M-20')).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: /keyboard-input-research replied to M-1 above/ }).click();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  // The newer group, closed by the default, is not reopened by the jump, now or after a reload.
  await expect(head(page, 'M-20')).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(head(page, 'M-20')).toHaveAttribute('aria-expanded', 'false');
  expect(await page.evaluate(() => JSON.parse(window.localStorage.getItem('pane.chat.agentMessageOpen') ?? '{}'))).toMatchObject({ 'orch:group-default:11': false, 'orch:group:M-1': true });
});
