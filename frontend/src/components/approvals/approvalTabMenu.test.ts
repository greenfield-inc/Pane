import { describe, expect, it, vi } from 'vitest';
import { approvalTabMenu, type ApprovalTabActions, type ApprovalTabMenuContext } from './approvalTabMenu';

const here: ApprovalTabMenuContext = { paneId: 'p1', fileHere: true, revealLabel: 'Reveal in Finder', refresh: () => undefined, close: () => undefined };

function actions(): Required<ApprovalTabActions> {
  return { copy: vi.fn(), openExternal: vi.fn(), reveal: vi.fn(), openInPane: vi.fn() };
}

const labels = (items: ReturnType<typeof approvalTabMenu>) => items.map(item => item.label);

describe('approvalTabMenu (T-153)', () => {
  it('a page: Copy URL, Refresh, Open in browser, Open in a Pane tab, then Close past a divider', () => {
    const act = actions();
    const items = approvalTabMenu({ label: 'PR #7', url: 'https://github.com/o/r/pull/7' }, here, act);
    expect(labels(items)).toEqual(['Copy URL', 'Refresh', 'Open in browser', 'Open in a Pane tab', 'Close tab']);
    expect(items.find(item => item.id === 'close')?.separatorBefore).toBe(true);
    items.find(item => item.id === 'copy')?.onClick?.();
    items.find(item => item.id === 'open-in-pane')?.onClick?.();
    expect(act.copy).toHaveBeenCalledWith('https://github.com/o/r/pull/7');
    expect(act.openInPane).toHaveBeenCalledWith('p1', { url: 'https://github.com/o/r/pull/7' });
  });

  it('a file here: Copy path, Reveal in Finder, Open in a Pane tab, Close', () => {
    const act = actions();
    const items = approvalTabMenu({ label: 'plan.md', path: '/w/plan.md' }, { ...here, refresh: undefined }, act);
    expect(labels(items)).toEqual(['Copy path', 'Reveal in Finder', 'Open in a Pane tab', 'Close tab']);
    items.find(item => item.id === 'reveal')?.onClick?.();
    items.find(item => item.id === 'open-in-pane')?.onClick?.();
    expect(act.reveal).toHaveBeenCalledWith('/w/plan.md');
    expect(act.openInPane).toHaveBeenCalledWith('p1', { filePath: '/w/plan.md' });
  });

  it('a Pane tab (#1975) only closes: its own menu is in its Pane', () => {
    const act = actions();
    const items = approvalTabMenu({ label: 'Open Stripe sign-in', panel: 'signin-tab', pane: 'worker', url: 'pane://open?pane=worker&panel=signin-tab' }, here, act);
    expect(labels(items)).toEqual(['Close tab']);
  });

  it('a file on another machine can be copied, but not revealed or opened here, and says where it is', () => {
    const items = approvalTabMenu({ label: 'plan.md', path: '/w/plan.md' }, { ...here, fileHere: false, machine: 'mac-mini' }, actions());
    expect(items.find(item => item.id === 'reveal')).toMatchObject({ disabled: true, description: 'On mac-mini' });
    expect(items.find(item => item.id === 'open-in-pane')).toMatchObject({ disabled: true, description: 'On mac-mini' });
    expect(items.find(item => item.id === 'copy')?.disabled).toBeUndefined();
  });

  it('asked from outside a Pane: no Pane tab to open', () => {
    const items = approvalTabMenu({ label: 'Docs', url: 'https://example.com' }, { ...here, paneId: undefined }, actions());
    expect(items.find(item => item.id === 'open-in-pane')).toMatchObject({ disabled: true, description: 'Asked from outside a Pane' });
  });

  it('the web app only copies and closes; another approval only closes', () => {
    expect(labels(approvalTabMenu({ label: 'plan.md', path: '/w/plan.md' }, here, { copy: vi.fn() }))).toEqual(['Copy path', 'Close tab']);
    expect(labels(approvalTabMenu({ label: 'Q-12', approval: 'Q-12' }, here, actions()))).toEqual(['Close tab']);
  });
});
