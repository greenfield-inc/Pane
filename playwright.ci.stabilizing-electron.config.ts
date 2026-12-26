import { defineConfig } from '@playwright/test';
import electronConfig from './playwright.chat-tabs.config';

// Reported only: Functional Smoke (stabilizing electron) runs these, and CI result does
// not wait for it. approval-pages-cross-machine.spec.ts (T-181) runs two isolated Panes connected over loopback
// with the remote listener; new, so it reports here until it has run green on Linux CI.
// approval-reply-attachments-cross-machine.spec.ts uses the same two-Pane setup, so it reports here
// too, and so does approval-image-viewer-cross-machine.spec.ts (D-680: walled-off pages and the image
// viewer on another machine's approval) and approval-page-links.spec.ts (links in those pages), and saved-page-walled-off.spec.ts (Pane Cloud's saved pages, shown the same way). The step sets PANE_ELECTRON_E2E=1.
export default defineConfig({
  ...electronConfig,
  testMatch: ['approval-pages-cross-machine.spec.ts', 'approval-reply-attachments-cross-machine.spec.ts', 'approval-image-viewer-cross-machine.spec.ts', 'approval-page-links.spec.ts', 'saved-page-walled-off.spec.ts'],
});
