import { chromium, type FullConfig } from '@playwright/test';

// Vite transforms a page's modules on their first request, which takes 10 s or more
// on a CI runner. Without this, whichever tests a run starts with wait on that inside
// their own timeouts, and one whose first check allows 10 s fails on a cold server
// (accessibility.spec.ts:450, run 48467977173). Loading each entry page once here
// moves that wait ahead of every test. Only the projects on Vite's dev server need it:
// the built renderer has nothing left to transform.

export default async function warmRenderer(config: FullConfig): Promise<void> {
  const source = config.projects.find(project => project.name === 'source');
  if (!source) throw new Error("The Playwright config has no 'source' project, so there is no dev server to warm. Remove its globalSetup.");
  const browser = await chromium.launch(source.use.launchOptions);
  try {
    const page = await browser.newPage({ baseURL: source.use.baseURL });
    await page.goto('/', { waitUntil: 'load', timeout: 120_000 });
    // Bounded: a page that keeps polling never goes idle, and its modules are loaded by then.
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
  } finally {
    await browser.close();
  }
}
