import { beforeEach, expect, it, vi } from 'vitest';

import type { ListeningPortsSnapshot } from '@shared/types/listeningPorts';

import { miniReact } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ relay: true, ports: null as unknown, asked: [] as unknown[] }));
vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@shared/remoteClient', () => ({ isRelayProfile: () => phone.relay, RemoteUnconfirmedResultError: class extends Error {} }));
vi.mock('../demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('./usePorts', () => ({ usePorts: () => ({ ports: phone.ports, error: null, refetch: () => undefined }) }));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ profile: { label: 'Studio' } }),
  useInvokeQuery: (_channel: string, [ask]: [unknown], { enabled }: { enabled: boolean }) => {
    if (enabled) phone.asked.push(ask);
    return { data: enabled ? { url: 'https://p5173.abc.runpane.net/?pane-ticket=T' } : undefined, error: null };
  },
  useInvokeMutation: () => ({ mutateAsync: ([port]: [number]) => { phone.asked.push(port); return Promise.resolve(); } }),
}));

const { useHostPage } = await import('./useHostPage');

const listing = (ports: ListeningPortsSnapshot['ports'], phonePages: ListeningPortsSnapshot['phone']) => ({ host: 'Studio', ports, phone: phonePages });
const vite = { port: 5173, kind: 'web' as const } as ListeningPortsSnapshot['ports'][number];
const page = () => miniReact.render(miniReact.create(), () => useHostPage('http://localhost:5173/app', 'autopilot')).page;

beforeEach(() => Object.assign(phone, { relay: true, ports: null, asked: [] }));

it('loads a page over the relay without Tailscale, asking only once the computer lists its port', () => {
  expect(page().kind).toBe('loading');
  phone.ports = listing([], { state: 'off', reason: 'Tailscale is not running' });
  expect(page().kind).toBe('refused');
  expect(phone.asked).toEqual([]);
  phone.ports = listing([vite], { state: 'off', reason: 'Tailscale is not running' });
  expect(page()).toMatchObject({ kind: 'web', src: 'https://p5173.abc.runpane.net/app?pane-ticket=T' });
  expect(phone.asked).toEqual([{ port: 5173 }]);
});

it('asks for a port’s address over Tailscale, then loads it', () => {
  phone.relay = false;
  phone.ports = listing([vite], { state: 'on', filesUrl: 'https://studio.example.ts.net:44300' });
  expect(page().kind).toBe('loading');
  expect(phone.asked).toEqual([5173]);
  phone.ports = listing([{ ...vite, phoneUrl: 'https://studio.example.ts.net:44301' }], { state: 'on', filesUrl: 'https://studio.example.ts.net:44300' });
  expect(page()).toMatchObject({ kind: 'web', src: 'https://studio.example.ts.net:44301/app' });
});

it('asks again when a page that had its address loses it, as when its server restarts', () => {
  phone.relay = false;
  const tab = miniReact.create();
  const shows = (port: ListeningPortsSnapshot['ports'][number]) => {
    phone.ports = listing([port], { state: 'on', filesUrl: 'https://studio.example.ts.net:44300' });
    return miniReact.render(tab, () => useHostPage('http://localhost:5173/app', 'autopilot')).page.kind;
  };
  expect([shows(vite), shows({ ...vite, phoneUrl: 'https://studio.example.ts.net:44301' }), shows(vite)]).toEqual(['loading', 'web', 'loading']);
  expect(phone.asked).toEqual([5173, 5173]);
});
