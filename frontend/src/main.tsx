// Linked from the page head, so the launch outline (index.html) paints with the app's own styles,
// the chat's message box included, before any of the app's code runs.
import './index.css';
import './components/agentChat/agentChat.css';
import './components/chatTab/chatTab.css';
import { loadReactScan } from './devtools/loadReactScan';
import { playLaunchIntro } from './launchIntro/launchIntro';

// The first launch's animation starts before the app's code loads, over it (index.html put its ground up).
playLaunchIntro('launch');

async function bootstrapDesktop(): Promise<void> {
  await loadReactScan();
  const { mountDesktopRenderer } = await import('./desktopBootstrap');
  mountDesktopRenderer();
}

bootstrapDesktop().catch(error => {
  console.error('Failed to bootstrap the Pane desktop renderer.', error);
  // Nothing will replace the launch outline (index.html), so it goes.
  document.getElementById('pane-launch-outline')?.remove();
  window.electronAPI?.diagnostics?.rendererFatal({
    kind: 'error',
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
    url: window.location.href
  }).catch(() => {});
});
