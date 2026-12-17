import { expect, it, vi } from 'vitest';

import type { SessionFile } from '@shared/types/sessionFiles';

const pushed = vi.hoisted(() => [] as object[]);
vi.mock('expo-router', () => ({ router: { push: (href: object) => { pushed.push(href); } } }));
vi.mock('react-native', () => ({ NativeModules: {}, Platform: { OS: 'ios' } }));
const opened = vi.hoisted(() => [] as string[]);
vi.mock('expo-linking', () => ({ openURL: (url: string) => { opened.push(url); return Promise.resolve(); } }));
vi.mock('@/ui', () => ({ toastFailure: () => undefined }));

const { resolveHref } = await vi.importActual<{ resolveHref(href: object): string }>('expo-router/build/link/href');
const { openFileViewer } = await import('./openFile');
const { fileKey } = await import('./sessionFiles');

/** The `file` the viewer gets: the router writes the route as text, reads it back, and useLocalSearchParams decodes it once more. */
function arrives(file: SessionFile): string {
  openFileViewer({ sessionId: 's1' }, file);
  const read = new URL(resolveHref(pushed.at(-1)!), 'http://pane').searchParams.get('file') ?? '';
  try { return decodeURIComponent(read); } catch { return read; }
}

it.each([
  { path: '/w/plan.html' }, { path: '/w/a plan + b.html' }, { path: '/w/100% done.html' }, { path: '/w/100%25.html' }, { path: 'C:\\w\\plan.html' },
  { url: 'https://example.com/a%20b' }, { url: 'https://example.com/login?next=https%3A%2F%2Fexample.com%2Fa&b=1#c' }, { url: 'https://example.com/design/a/Home?node-id=1%3A2' },
])('opens $path$url as the file it is in the list', where => {
  const file: SessionFile = { label: 'x', kind: 'page', machine: 'studio', ...where };
  expect(arrives(file)).toBe(fileKey(file));
});

it('keeps an address with an escape apart from the same one without', () => {
  const key = (url: string) => fileKey({ url, machine: 'studio' });
  expect(key('https://example.com/a%20b')).not.toBe(key('https://example.com/a b'));
});

it('hands a GitHub page to the phone, for the GitHub app, in place of the viewer', () => {
  const before = pushed.length;
  openFileViewer({ notifyId: 'n1' }, { label: 'PR #795', kind: 'page', machine: 'studio', url: 'https://github.com/greenfield-inc/Pane/pull/795' });
  expect(opened).toEqual(['https://github.com/greenfield-inc/Pane/pull/795']);
  expect(pushed.length).toBe(before);
});
