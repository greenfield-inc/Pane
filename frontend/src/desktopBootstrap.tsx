import { remoteFailureKind, reportUnknownRemoteDelivery } from './utils/remoteFailure';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ThemeProvider } from './contexts/ThemeContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BrowserFallback } from './components/BrowserFallback';
import { ipcErrorCode, stripIpcWrapper } from './utils/ipcErrorMessage';
import { READ_ONLY_ACCESS_CODE } from '../../shared/types/accessLevel';
import { showActionError } from './stores/errorStore';
import { startCaretRest } from './services/caretRest';
import { startComputerKeyboard } from './services/computerKeyboard';
import { startLaunchOutlineFallback } from './utils/launchOutline';
import './styles/markdown-preview.css';
import './styles/notebook-preview.css';

let mounted = false;

interface RendererErrorDetails {
  toString(): string;
}

type RendererErrorValue = Error | string | RendererErrorDetails | null | undefined;

const REMOTE_HOST_UNREACHABLE = /'daemon:invoke'.*\b(?:ENETUNREACH|EHOSTUNREACH|ENETDOWN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/;

/** How Monaco ends work it no longer needs, such as word highlights for an editor that just closed. */
function isEditorCancellation(value: RendererErrorValue): boolean {
  return value instanceof Error && value.name === 'Canceled' && value.message === 'Canceled';
}

function getErrorMessage(value: RendererErrorValue): string {
  if (value instanceof Error) return value.message;
  try {
    return JSON.stringify(value) || String(value);
  } catch {
    return String(value);
  }
}

function getErrorStack(value: RendererErrorValue): string | undefined {
  return value instanceof Error ? value.stack : undefined;
}

function reportRendererFatal(payload: {
  kind: 'unhandledrejection' | 'error';
  message: string;
  stack?: string;
  url?: string;
  line?: number;
  column?: number;
}) {
  window.electronAPI?.diagnostics?.rendererFatal(payload).catch(() => {});
}

export function mountDesktopRenderer(): void {
  if (mounted) return;
  mounted = true;
  // First, so no other key listener sees a key that goes to another computer.
  startComputerKeyboard();
  startCaretRest();
  startLaunchOutlineFallback();

  // Global error handlers catch failures outside React error boundaries.
  window.addEventListener('unhandledrejection', (event) => {
    if (isEditorCancellation(event.reason)) {
      // Nothing failed: switching Panes quickly closes editors that are still working.
      event.preventDefault();
      return;
    }
    const remoteMessage = event.reason instanceof Error ? event.reason.message : String(event.reason);
    if (remoteFailureKind(remoteMessage)) {
      reportUnknownRemoteDelivery(remoteMessage);
      event.preventDefault();
      return;
    }
    if (REMOTE_HOST_UNREACHABLE.test(getErrorMessage(event.reason))) {
      // The remote host dropped (sleep, a network change). The connection
      // status reports it and the client reconnects; this is not a crash.
      console.warn('Remote host unreachable:', event.reason);
      event.preventDefault();
      return;
    }
    if (ipcErrorCode(event.reason) === READ_ONLY_ACCESS_CODE) {
      // Right after a click or key the person asked for it, so the host's reason shows; a background call nobody asked for doesn't.
      if (navigator.userActivation?.isActive) showActionError('Read only', event.reason);
      else console.warn('Refused by a read-only computer:', event.reason);
      event.preventDefault();
      return;
    }
    console.error('Unhandled promise rejection:', event.reason);
    reportRendererFatal({
      kind: 'unhandledrejection',
      message: getErrorMessage(event.reason),
      stack: getErrorStack(event.reason),
      url: window.location.href,
    });
    event.preventDefault();
    alert(`Something went wrong: ${stripIpcWrapper(getErrorMessage(event.reason))}\n\nPane is still running. If something looks wrong, restart Pane.`);
  });

  window.addEventListener('error', (event) => {
    console.error('Uncaught error:', event.error);
    reportRendererFatal({
      kind: 'error',
      message: getErrorMessage(event.error || event.message),
      stack: getErrorStack(event.error),
      url: event.filename || window.location.href,
      line: event.lineno,
      column: event.colno,
    });
  });

  // Prevent Chromium from navigating away when files are dropped outside a registered drop zone.
  window.addEventListener('dragover', (event) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  });

  const root = ReactDOM.createRoot(document.getElementById('root')!);
  if (!window.electronAPI) {
    root.render(
      <React.StrictMode>
        <BrowserFallback />
      </React.StrictMode>,
    );
    return;
  }

  root.render(
    <React.StrictMode>
      <ErrorBoundary>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
