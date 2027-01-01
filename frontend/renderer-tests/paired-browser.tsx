import { createRoot } from 'react-dom/client';
import type { ToolPanel } from '../../shared/types/panels';
import type { BrowserInput } from '../../shared/types/browserStream';
import { BrowserLayer, BrowserSlot } from '../src/components/panels/browser/BrowserLayer';
import '../src/index.css';

// A paired desktop. Only the Electron bridge is simulated. The host starts
// with a wide page and resizes to the space this viewer reports on Take over.
const options = new URLSearchParams(location.search);
const url = 'https://example.test/login';
const panel: ToolPanel = {
  id: 'login', sessionId: 'pane', type: 'browser', title: 'Sign in',
  state: { isActive: true, customState: { currentUrl: url } },
  metadata: { createdAt: '', lastActiveAt: '', position: 0, openedBy: { source: 'agent' } },
};
let size = { width: 1200, height: 600 };
let viewer: string | undefined;
let room = size;
let version = 1;
const input: BrowserInput[] = [];
const host = 'studio-mac';
const events = new EventTarget();
const changed = () => new Promise<void>(resolve => {
  const done = () => {
    clearTimeout(timer);
    events.removeEventListener('change', done);
    resolve();
  };
  const timer = setTimeout(done, 1000);
  events.addEventListener('change', done);
});
const noop = () => () => {};
type Call =
  | ['browser:watch', string, string, typeof size | null]
  | ['browser:driver', string, string, string]
  | ['browser:input', string, string, BrowserInput[]]
  | ['browser:frame', string, string, number]
  | ['browser:view', string, number]
  | ['ports:list'];
Object.assign(window, {
  pairedInput: input,
  electronAPI: {
    remoteDaemon: {
      getConnectionState: async () => options.has('unknown') ? { success: false } : { success: true, data: { mode: 'remote', status: 'connected', activeProfileLabel: host } },
      getHostState: async () => ({ success: true }), onHostStateChanged: noop, onConnectionStateChanged: noop,
    },
    events: { onPanelUpdated: noop, onListeningPortsChanged: noop, onRemoteDaemonResyncRequested: noop },
    invoke: async (...[channel, id, who, value]: Call) => {
      if (channel === 'ports:list') return { host, ports: [] };
      if (!channel.startsWith('browser:') || id !== panel.id) return;
      if (options.has('older')) return { success: false, error: 'No handler registered for ' + channel };
      if (channel === 'browser:watch' && value) {
        viewer = who;
        room = { width: value.width, height: value.height };
      }
      if (channel === 'browser:driver' && who === 'person' && value === viewer) {
        size = room;
        version++;
        events.dispatchEvent(new Event('change'));
        return { success: true };
      }
      if (channel === 'browser:view') {
        if (who === version) await changed();
        return { version, host, url, title: panel.title, loading: false, canGoBack: false, canGoForward: false,
          pointer: 'default', downloads: [], driver: version > 1 ? { by: 'person' } : undefined,
          signIn: options.has('passkey') ? { site: 'Example', url, passkey: true } : undefined };
      }
      if (channel === 'browser:frame') {
        if (value === version) await changed();
        if (value === version) return { unchanged: true, seq: version };
        const canvas = Object.assign(document.createElement('canvas'), size);
        const context = canvas.getContext('2d')!;
        context.fillStyle = 'white';
        context.fillRect(0, 0, size.width, size.height);
        context.font = '18px system-ui';
        context.fillStyle = '#243348';
        context.fillText('Sign in', size.width / 2 - 100, size.height / 2 - 40);
        context.strokeRect(size.width / 2 - 100, size.height / 2 - 20, 200, 40);
        return { frame: { seq: version, ...size, data: canvas.toDataURL('image/jpeg') } };
      }
      if (channel === 'browser:input' && who === viewer) {
        input.push(...value);
        return { field: 'text' };
      }
    },
  },
});
createRoot(document.getElementById('root')!).render(<><div className="h-screen"><BrowserSlot panel={panel} isActive /></div><BrowserLayer /></>);
