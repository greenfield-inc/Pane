import { defineConfig } from '@playwright/test';
import electronConfig from './playwright.chat-tabs.config';

// Reported only: Functional Smoke (Electron) runs these in a step that reports without
// failing the job. approval-pages-cross-machine.spec.ts (T-181) runs two isolated Panes connected over loopback
// with the remote listener; new, so it reports here until it has run green on Linux CI. The step
// sets PANE_ELECTRON_E2E=1.
export default defineConfig({
  ...electronConfig,
  testMatch: ['approval-pages-cross-machine.spec.ts'],
});
