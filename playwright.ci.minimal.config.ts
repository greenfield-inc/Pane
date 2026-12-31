import { defineConfig, devices } from '@playwright/test';
import { CHAT_PROJECTS } from './playwright.agent-chat.config';
import { getPlaywrightBaseURL, getPlaywrightBuiltServer, getPlaywrightPort, getPlaywrightServerEnv } from './playwright.shared';

const builtPort = getPlaywrightPort();
const sourcePort = builtPort + 1;
// No GPU on CI runners.
const CI_CHROMIUM_ARGS = ['--disable-gpu', '--disable-dev-shm-usage', '--disable-setuid-sandbox', '--no-sandbox'];

// Every spec that opens the app's own pages with a mocked Electron API. They run on the
// built renderer, the one people run: a page load there fetches a few bundled files,
// where Vite's dev server sends every source module one by one to every test.
// scripts/ci-test-inventory.mjs fails CI when a spec in tests/ runs in no lane, so a
// new spec must be added here, to another CI config, or to its NOT_IN_CI list.
// terminal-blur-recovery.spec.ts runs in its own lane (playwright.ci.webgl.config.ts).
const BROWSER_SPECS = [
  'accessibility.spec.ts',
  'accounts.spec.ts',
  'add-project-dialog.spec.ts',
  'agent-status.spec.ts',
  'agent-usage.spec.ts',
  'all-machines.spec.ts',
  'analytics-consent.spec.ts',
  'appearance-bootstrap.spec.ts',
  'approval-copy-text.spec.ts',
  'approval-explainer-update.spec.ts',
  'approval-page-links-browser.spec.ts',
  'approval-tab-link.spec.ts',
  'approval-web-page.spec.ts',
  'approvals-system.spec.ts',
  'archive-cleanup.spec.ts',
  'browser-saved-logins.spec.ts',
  'changes-list-perf.spec.ts',
  'changes-list.spec.ts',
  'chat-enter-focus.spec.ts',
  'chrome-evidence.spec.ts',
  'codeless-remote.spec.ts',
  'command-palette.spec.ts',
  'controller.spec.ts',
  'create-new.spec.ts',
  'create-new-navigation.spec.ts',
  'commit-dialog.spec.ts',
  'computer-tab.spec.ts',
  'desktop-notifications.spec.ts',
  'discord-presence.spec.ts',
  'dropdown-keyboard-nav.spec.ts',
  'empty-pane.spec.ts',
  'feedback.spec.ts',
  'file-editor-lifecycle.spec.ts',
  'file-tree-selection.spec.ts',
  'file-tree-shortcuts.spec.ts',
  'find-in-tab.spec.ts',
  'finished-command.spec.ts',
  'former-todo-sessions.spec.ts',
  'glass-base.spec.ts',
  'glass-inside.spec.ts',
  'glass-overlays.spec.ts',
  'home-usage-card.spec.ts',
  'html-editable-source.spec.ts',
  'html-explorer-open.spec.ts',
  'launch-shortcuts.spec.ts',
  'leaderboard.spec.ts',
  'live-preview-toast.spec.ts',
  'local-page-scheme.spec.ts',
  'main-repo-isolation.spec.ts',
  'main-repo-push.spec.ts',
  'mermaid-preview.spec.ts',
  'mission-control.spec.ts',
  'notebook-preview.spec.ts',
  'motion-remote.spec.ts',
  'motion.spec.ts',
  'moved-loops-dialog.spec.ts',
  'narrow-widths.spec.ts',
  'native-mobile.spec.ts',
  'notify.spec.ts',
  'orchestration-sessions.spec.ts',
  'pair-phone.spec.ts',
  'pane-order.spec.ts',
  'panel-detail-parity.spec.ts',
  'pause.spec.ts',
  'phone-terminal-page.spec.ts',
  'profiles.spec.ts',
  'project-dashboard-refresh.spec.ts',
  'remote-errors.spec.ts',
  'remote-host-switcher.spec.ts',
  'remote-network-rejection.spec.ts',
  'remote-pwa-browser.spec.ts',
  'remote-pwa-browser-stream.spec.ts',
  'remote-pwa-explorer.spec.ts',
  'remote-pwa-sidebar.spec.ts',
  'remote-pwa-terminal-size.spec.ts',
  'remote-pwa-view-state.spec.ts',
  'remote-runtime-state.spec.ts',
  'remote-setup-draft.spec.ts',
  'resume-selection.spec.ts',
  'review-availability.spec.ts',
  'safe-saving.spec.ts',
  'session-board.spec.ts',
  'session-import-card.spec.ts',
  'session-groups.spec.ts',
  'session-move-dialog.spec.ts',
  'settings.spec.ts',
  'shortcut-sheet.spec.ts',
  'shortcuts-settings.spec.ts',
  'sidebar-compact.spec.ts',
  'sidebar-resize.spec.ts',
  'sidebar-session-status.spec.ts',
  'smoke.spec.ts',
  'split-groups.spec.ts',
  'ssh-hosts.spec.ts',
  'start-link-dialog.spec.ts',
  'startup-notice.spec.ts',
  'summary-policy.spec.ts',
  'tailnet-https-banner.spec.ts',
  'terminal-dock.spec.ts',
  'terminal-file-links.spec.ts',
  'terminal-keyboard-input.spec.ts',
  'terminal-size-owner.spec.ts',
  'terminal-selection-popover.spec.ts',
  'terminal-shortcuts.spec.ts',
  'terminal-upload-button.spec.ts',
  'theme-palettes.spec.ts',
  'theme-screenshots.spec.ts',
  'usage-and-limits.spec.ts',
  'window-title-bar.spec.ts',
];

// Specs that load source modules in the page (`/@fs/` fixtures, `/src/` stores) or intercept
// `/src/` requests, which only Vite's dev server serves. The chat composer specs (CHAT_PROJECTS) do too.
const SOURCE_SPECS = [
  'adaptive-panel-layout.spec.ts',
  'browser-ports.spec.ts',
  'device-tab.spec.ts',
  'dictation.spec.ts',
  'file-preview-lifecycle.spec.ts',
  'keyboard-navigation.spec.ts',
  'launch-intro.spec.ts',
  'launch-outline.spec.ts',
  'link-popover.spec.ts',
  'machine-health-cards.spec.ts',
  'machine-health-resources.spec.ts',
  'notify-cards.spec.ts',
  'onboarding-open-project.spec.ts',
  'pdf-document.spec.ts',
  'session-logs.spec.ts',
];

const chromium = { ...devices['Desktop Chrome'], launchOptions: { args: CI_CHROMIUM_ARGS } };
const onSource = { baseURL: getPlaywrightBaseURL(sourcePort) };

export default defineConfig({
  testDir: './tests',
  // Loads the dev server's page once, so no test waits on Vite's first transform.
  globalSetup: './tests/warmRenderer.ts',
  // Allow enough time for cold CI startup while keeping failures bounded.
  timeout: 30 * 1000,
  expect: {
    // Reduce expect timeout for faster failures
    timeout: 5000
  },
  // Run tests in files in parallel
  fullyParallel: true,
  // Fail the build on CI if you accidentally left test.only in the source code
  forbidOnly: true,
  // No retries for minimal tests
  retries: 0,
  // Over 3 Code Quality dispatch runs each (Oct 31), this suite took 206-209 s
  // on 2 workers (runs 41161695357, 41162991850, 41164372909), 180-202 s on 3
  // (41161697239, 41162994039, 41164374400) and 195-199 s on 4 (41161699481,
  // 41162996098, 41164376197). 3 and 4 tie; 2 is slower.
  workers: 3,
  // Reporter optimized for CI
  reporter: [
    ['list'],
    ['github'],
  ],
  
  use: {
    // Base URL to use in actions like await page.goto('/')
    baseURL: getPlaywrightBaseURL(builtPort),
    // Collect trace only on failure to save time
    trace: 'retain-on-failure',
    // Take screenshot on failure
    screenshot: 'only-on-failure',
    // Reduce viewport for faster rendering
    viewport: { width: 1280, height: 720 },
    launchOptions: { args: CI_CHROMIUM_ARGS },
  },

  // Configure projects for major browsers. The chat composer specs run at the
  // desktop and phone sizes playwright.agent-chat.config.ts gives them.
  projects: [
    {
      name: 'chromium',
      testMatch: BROWSER_SPECS,
      use: chromium,
    },
    {
      name: 'source',
      testMatch: SOURCE_SPECS,
      use: { ...chromium, ...onSource },
    },
    ...CHAT_PROJECTS.map((project) => ({
      ...project,
      use: { ...chromium, ...project.use, ...onSource },
    })),
  ],

  // The tests mock the Electron API (tests/electronApiMock.ts), so they need
  // only the renderer from Vite, not the Electron app.
  webServer: [
    getPlaywrightBuiltServer(builtPort),
    {
      command: 'pnpm --filter frontend exec vite',
      port: sourcePort,
      reuseExistingServer: false,
      timeout: 45 * 1000,
      env: getPlaywrightServerEnv(sourcePort),
    },
  ],
});
