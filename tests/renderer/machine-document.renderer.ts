import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    machineDocumentTest: {
      show: (id: string) => void;
      answer: (approval: string, title: string) => void;
      reads: () => unknown[][];
    };
  }
}

const reads = (page: Page) => page.evaluate(() => window.machineDocumentTest.reads());

// T-181: a linked page is read for its approval. The same component showing another approval's
// link at the same path reads again for that approval, and the first read's late answer is dropped.
test('a document view reads again for another approval at the same path, and drops the first answer', async ({ page }) => {
  await page.goto('/renderer-tests/machine-document.html');
  await expect.poll(() => reads(page)).toEqual([['mini', 'autopilot:read-doc', ['/work/mock/index.html', { inline: true, approval: 'q1' }]]]);
  await page.evaluate(() => window.machineDocumentTest.show('q2'));
  await expect.poll(() => reads(page)).toHaveLength(2);
  expect((await reads(page))[1]).toEqual(['mini', 'autopilot:read-doc', ['/work/mock/index.html', { inline: true, approval: 'q2' }]]);
  await page.evaluate(() => window.machineDocumentTest.answer('q2', 'Second approval'));
  const frame = page.frameLocator('[data-testid="approvals-machine-page"]');
  await expect(frame.locator('h1')).toHaveText('Second approval');
  // The first approval's read answers late: it is not shown.
  await page.evaluate(() => window.machineDocumentTest.answer('q1', 'First approval'));
  await page.waitForTimeout(200);
  await expect(frame.locator('h1')).toHaveText('Second approval');
});
