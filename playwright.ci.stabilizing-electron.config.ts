import { defineConfig } from '@playwright/test';
import electronConfig from './playwright.chat-tabs.config';

// Reported only: Functional Smoke (Electron) runs these in a step that reports without
// failing the job. todos-upgrade.spec.ts (R21, added by #1481) hung past its 180 s timeout
// once on main (run 44596759187) after passing 10 of 10 in probe #1610, cause not yet
// known; it returns to playwright.chat-tabs.config.ts once it is found.
// approval-pages-cross-machine.spec.ts (T-181) runs two isolated Panes connected over loopback
// with the remote listener; new, so it reports here until it has run green on Linux CI.
// approval-reply-attachments-cross-machine.spec.ts uses the same two-Pane setup, so it reports here
// too. The step sets PANE_ELECTRON_E2E=1.
export default defineConfig({
  ...electronConfig,
  testMatch: ['todos-upgrade.spec.ts', 'approval-pages-cross-machine.spec.ts', 'approval-reply-attachments-cross-machine.spec.ts'],
});
