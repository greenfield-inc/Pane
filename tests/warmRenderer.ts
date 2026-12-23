import { chromium, type FullConfig } from '@playwright/test';

// Vite transforms a page's modules on their first request, which takes 10 s or more
// on a CI runner. Without this, whichever tests a run starts with wait on that inside
// their own timeouts, and one whose first check allows 10 s fails on a cold server
// (accessibility.spec.ts:450, run 48467977173). Loading each entry page once here
// moves that wait ahead of every test.
const ENTRY_PAGES = ['/', '/remote.html', '/chat-tab-composer.html'];

export default async function warmRenderer(config: FullConfig): Promise<void> {
  const { baseURL, launchOptions } = config.projects[0].use;
  const browser = await chromium.launch(launchOptions);
  try {
    await Promise.all(ENTRY_PAGES.map(async (entry) => {
      const page = await browser.newPage({ baseURL });
      await page.goto(entry, { waitUntil: 'load', timeout: 120_000 });
      // Bounded: a page that keeps polling never goes idle, and its modules are loaded by then.
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
    }));
  } finally {
    await browser.close();
  }
}
