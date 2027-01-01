// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConnectionChecklist } from './ConnectionChecklist';
import { useNavigationStore } from '../stores/navigationStore';
import { RemoteWorkspace } from './RemoteWorkspace';
import type { RemoteConnectionCheck } from '../../../shared/types/remoteDaemon';

const failedCheck: RemoteConnectionCheck = {
  id: 3,
  profileId: 'devbox',
  hostLabel: 'devbox',
  route: 'Tailscale',
  address: '100.84.12.7',
  outcome: 'failed',
  rows: [
    { stage: 'reachable', status: 'passed', label: 'Host reachable', metric: '38 ms' },
    {
      stage: 'running',
      status: 'failed',
      label: 'Pane daemon not running on devbox',
      detail: 'Nothing answered on port 42137.',
      fix: { kind: 'run-on-host', label: 'Start it', command: 'npx --yes runpane@latest daemon repair --yes' },
    },
    { stage: 'signed-in', status: 'running', label: 'Signed in' },
    { stage: 'version', status: 'waiting', label: 'Versions match' },
  ],
  // No zone suffix: parsed as local time, so it formats the same in any time zone.
  lastConnectedAt: '2026-10-26T09:12:00',
  hostVersion: '2.4.200',
};

const text = (html: string) => html.replace(/<[^>]+>/g, '');
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => match[1]);

function render(check: RemoteConnectionCheck) {
  const markup = renderToStaticMarkup(
    <ConnectionChecklist check={check} onOpenSettings={() => undefined} />,
  );
  const rows = [...markup.matchAll(/<li[\s\S]*?<\/li>/g)].map((match) => match[0]);
  const row = (label: string) => {
    const match = rows.find((item) => text(item).includes(label));
    if (!match) throw new Error(`No row for ${label}`);
    return match;
  };
  /** The class list of a row's status badge, the first span in the row. */
  const badge = (label: string) => /<span class="([^"]*)"/.exec(row(label))?.[1] ?? '';
  return { markup, row, badge };
}

describe('ConnectionChecklist', () => {
  it('shows the host, route and each row in its state', () => {
    const { markup, row } = render(failedCheck);

    expect(markup).toContain('>Connecting to devbox</h2>');
    expect(text(markup)).toContain('over Tailscale · 100.84.12.7');

    expect(row('Host reachable')).toContain('data-status="passed"');
    expect(text(row('Host reachable'))).toBe('Host reachable38 ms');

    const failed = row('Pane daemon not running on devbox');
    expect(failed).toContain('<p class="font-semibold">Pane daemon not running on devbox</p>');
    expect(text(failed)).toContain('Nothing answered on port 42137.');
    expect(buttons(failed)).toEqual(['Start it']);

    expect(row('Versions match')).toContain('opacity-60');
    expect(text(row('Versions match'))).toBe('Versions matchwaiting');
  });

  it('holds the running spinner in the same 16px box as every other badge', () => {
    const { badge } = render(failedCheck);

    expect(badge('Signed in')).toContain('animate-spin');
    for (const label of ['Host reachable', 'Pane daemon not running on devbox', 'Signed in', 'Versions match']) {
      expect(badge(label)).toContain('h-4 w-4');
    }
  });

  it('shows a version difference as a passed row with the host version, and nothing to press to continue', () => {
    const { markup, row } = render({
      ...failedCheck,
      outcome: 'running',
      rows: [
        { stage: 'reachable', status: 'passed', label: 'Host reachable', metric: '38 ms' },
        { stage: 'version', status: 'passed', label: 'devbox runs an older Pane', metric: '2.4.200' },
        { stage: 'workspace', status: 'running', label: 'Workspace loaded' },
      ],
    });

    const version = row('devbox runs an older Pane');
    expect(version).toContain('data-status="passed"');
    expect(text(version)).toBe('devbox runs an older Pane2.4.200');
    expect(buttons(markup)).toEqual(['Close', 'Use this computer', 'Connection settings']);
  });

  it('builds the footnote only from what the app knows', () => {
    const footnote = (check: Partial<RemoteConnectionCheck>) =>
      /<p class="mt-2\.5[^"]*">(.*?)<\/p>/.exec(render({ ...failedCheck, ...check }).markup)?.[1] ?? null;

    expect(footnote({})).toBe('Last connected at 09:12, running Pane 2.4.200.');
    expect(footnote({ hostVersion: null })).toBe('Last connected at 09:12.');
    expect(footnote({ lastConnectedAt: null })).toBe('devbox runs Pane 2.4.200.');
    expect(footnote({ lastConnectedAt: null, hostVersion: null })).toBeNull();
  });
});

describe('leaving a connection checklist', () => {
  const dismissCheck = vi.fn(async () => ({ success: true }));
  const updateClientState = vi.fn(async () => ({ success: true }));
  let root: ReturnType<typeof createRoot>;
  function mount(check = failedCheck) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', { remoteDaemon: { dismissCheck, updateClientState } });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    act(() => root.render(<RemoteWorkspace dimmed={false}>
      <ConnectionChecklist check={check} onOpenSettings={() => undefined} />
    </RemoteWorkspace>));
  }
  const button = (label: string) => [...document.querySelectorAll('button')].find(item => item.textContent === label)!;
  const escape = (target: HTMLElement) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('lets a dialog take Escape first, then closes the card without changing computers', () => {
    mount();
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('aria-modal', 'true');
    escape(document.body);
    expect(dismissCheck).not.toHaveBeenCalled();
    dialog.remove();
    escape(button('Retry'));
    expect(dismissCheck).toHaveBeenCalledWith(3);
    expect(updateClientState).not.toHaveBeenCalled();
  });

  it.each([['running', 'Cancel'], ['failed', 'Close']] as const)('can leave a %s attempt', (outcome, label) => {
    mount({ ...failedCheck, outcome });
    button(label).click();
    expect(dismissCheck).toHaveBeenCalledWith(3);
  });

  it('leaves on navigation, including a click on the already selected sidebar row', () => {
    mount();
    const sidebar = document.body.appendChild(document.createElement('div'));
    sidebar.dataset.focusRegion = 'sidebar';
    const row = sidebar.appendChild(document.createElement('button'));
    row.dataset.sidebarKey = 'session-build';
    row.click();
    expect(dismissCheck).toHaveBeenCalledWith(3);
    dismissCheck.mockClear();
    useNavigationStore.getState().navigateToProject(42);
    expect(dismissCheck).toHaveBeenCalledWith(3);
  });

  it('retries the failed host or explicitly clears the selected profile to go local', () => {
    mount();
    button('Retry').click();
    expect(updateClientState).toHaveBeenCalledWith({ mode: 'remote', activeProfileId: 'devbox' });
    button('Use this computer').click();
    expect(updateClientState).toHaveBeenCalledWith({ mode: 'local', activeProfileId: null });
  });
});
