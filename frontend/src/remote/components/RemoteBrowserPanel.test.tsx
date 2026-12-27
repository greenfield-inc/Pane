// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../../shared/types/panels';
import { RemoteBrowserPanel } from './RemoteBrowserPanel';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // happy-dom loads no frames and logs each one it skips.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const panel: ToolPanel = {
  id: 'b1', sessionId: 'pane-1', type: 'browser', title: 'Browser',
  state: { isActive: true, customState: { currentUrl: 'http://localhost:5173/checkout?step=2' } },
  metadata: { createdAt: '', lastActiveAt: '', position: 1 },
};
const noop = () => undefined;
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

/** A relay computer that hands out tickets T1, T2, … in order. */
async function mountOnRelay() {
  let issued = 0;
  const onRelayAddress = vi.fn(async () => `https://p5173.abc.runpane.net/?pane-ticket=T${++issued}`);
  await act(async () => root.render(
    <RemoteBrowserPanel panel={panel} ports={null} onRefreshPorts={noop} onNavigate={noop} onRequestAddress={noop} onError={noop} onRelayAddress={onRelayAddress} />,
  ));
  return onRelayAddress;
}

it('copies a fresh one-time link, not the one the frame already used', async () => {
  const items: Array<Record<string, Promise<Blob>>> = [];
  vi.stubGlobal('ClipboardItem', class { constructor(data: Record<string, Promise<Blob>>) { items.push(data); } });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: vi.fn(async () => undefined), writeText: vi.fn() } });
  vi.stubGlobal('isSecureContext', true);
  const onRelayAddress = await mountOnRelay();
  expect(document.querySelector('iframe')?.getAttribute('src')).toBe('https://p5173.abc.runpane.net/checkout?pane-ticket=T1&step=2');

  await act(async () => button('Copy URL')?.click());

  expect(onRelayAddress).toHaveBeenCalledTimes(2);
  expect(await (await items[0]['text/plain']).text()).toBe('https://p5173.abc.runpane.net/checkout?pane-ticket=T2&step=2');
  expect(button('Copied. Works once, for the next hour.')).not.toBeNull();
});

it('opens a fresh one-time link outside Pane', async () => {
  const opened = { opener: 'Pane', location: { href: '' }, close: vi.fn() };
  const open = vi.fn(() => opened);
  vi.stubGlobal('open', open);
  await mountOnRelay();

  await act(async () => button('Open in Safari')?.click());

  expect(open).toHaveBeenCalledWith('', '_blank');
  expect(opened.opener).toBeNull();
  expect(opened.location.href).toBe('https://p5173.abc.runpane.net/checkout?pane-ticket=T2&step=2');
});

it('stops offering the entry file after the preview follows a link and restores it on reload', async () => {
  const file = { ...panel, state: { isActive: true, customState: { currentUrl: 'file:///work/report.html' } } };
  const readFile = vi.fn(async () => { throw new Error('gone'); });
  await act(async () => root.render(
    <RemoteBrowserPanel panel={file} readFile={readFile} ports={{ host: 'mini', ports: [], phone: { state: 'on', filesUrl: 'https://files.example.org' } }}
      onRefreshPorts={noop} onNavigate={noop} onRequestAddress={noop} onError={noop} />,
  ));
  const load = () => act(async () => { document.querySelector('iframe')?.dispatchEvent(new Event('load')); });
  await load();
  await act(async () => button('Download report.html')?.click());
  expect(readFile).toHaveBeenCalledWith('file:///work/report.html');
  await load();
  expect(button('Download report.html')).toBeNull();
  await act(async () => button('Reload')?.click());
  await load();
  expect(button('Download report.html')).not.toBeNull();
});
