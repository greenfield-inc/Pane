import type { MenuItemConstructorOptions, PopupOptions, WebContents } from 'electron';
import { Menu } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachEditContextMenu, installApplicationMenu, showContextMenu } from './nativeMenus';

/** The menu showContextMenu built and how it popped it up. */
interface ShownMenu {
  template: MenuItemConstructorOptions[];
  popup?: PopupOptions;
}

function captureMenu(): ShownMenu {
  const shown: ShownMenu = { template: [] };
  vi.mocked(Menu.buildFromTemplate).mockImplementationOnce((template) => {
    // SAFETY: showContextMenu passes only constructor options, never built MenuItems.
    shown.template = template as MenuItemConstructorOptions[];
    // SAFETY: showContextMenu reads only popup from the built menu.
    return { popup: (options?: PopupOptions) => { shown.popup = options; } } as Electron.Menu;
  });
  return shown;
}

function click(item: MenuItemConstructorOptions | undefined) {
  // SAFETY: The handlers under test ignore click's arguments.
  item?.click?.(undefined as never, undefined, undefined as never);
}

describe('showContextMenu', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the listed items and resolves with the chosen id', async () => {
    const shown = captureMenu();
    // SAFETY: Choosing an item calls no WebContents method.
    const contents = {} as WebContents;

    const choice = showContextMenu(contents, [
      { type: 'item', id: 'copy', label: 'Copy', enabled: false, accelerator: 'Cmd+C' },
      { type: 'separator' },
      { type: 'item', id: 'open-url', label: 'Open URL', enabled: true },
    ]);

    expect(shown.template).toEqual([
      expect.objectContaining({ label: 'Copy', enabled: false, accelerator: 'Cmd+C', registerAccelerator: false }),
      { type: 'separator' },
      expect.objectContaining({ label: 'Open URL', enabled: true }),
    ]);
    click(shown.template[2]);
    await expect(choice).resolves.toBe('open-url');
  });

  it('performs Paste natively, so the focused element gets a paste event', async () => {
    const shown = captureMenu();
    const paste = vi.fn();
    // SAFETY: Paste is the only WebContents member the menu uses.
    const contents = { paste } as WebContents;

    const choice = showContextMenu(contents, [{ type: 'paste', id: 'paste', label: 'Paste', enabled: true }]);
    click(shown.template[0]);

    await expect(choice).resolves.toBe('paste');
    expect(paste).toHaveBeenCalledOnce();
  });

  it('performs Look Up natively, named after the selection', async () => {
    const shown = captureMenu();
    const showDefinitionForSelection = vi.fn();
    // SAFETY: Look Up is the only WebContents member the menu uses.
    const contents = { showDefinitionForSelection } as WebContents;

    const choice = showContextMenu(contents, [{ type: 'look-up', id: 'look-up', text: 'a selection longer than the label shows' }]);
    expect(shown.template[0]?.label).toBe('Look Up “a selection longer than …”');
    click(shown.template[0]);

    await expect(choice).resolves.toBe('look-up');
    expect(showDefinitionForSelection).toHaveBeenCalledOnce();
  });

  it('resolves with null when the menu closes without a choice', async () => {
    vi.useFakeTimers();
    const shown = captureMenu();
    // SAFETY: Dismissing the menu calls no WebContents method.
    const choice = showContextMenu({} as WebContents, [{ type: 'item', id: 'copy', label: 'Copy', enabled: true }]);

    shown.popup?.callback?.();
    await vi.runAllTimersAsync();

    await expect(choice).resolves.toBeNull();
  });

  it('keeps a choice whose click arrives just after the close callback', async () => {
    vi.useFakeTimers();
    const shown = captureMenu();
    // SAFETY: Choosing an item calls no WebContents method.
    const choice = showContextMenu({} as WebContents, [{ type: 'item', id: 'copy', label: 'Copy', enabled: true }]);

    shown.popup?.callback?.();
    click(shown.template[0]);
    await vi.runAllTimersAsync();

    await expect(choice).resolves.toBe('copy');
  });
});

describe('attachEditContextMenu', () => {
  /** Right-clicks a page that attachEditContextMenu watches, with Electron's context-menu params. */
  function rightClick(params: Partial<Electron.ContextMenuParams>): void {
    let listener: ((event: Electron.Event, params: Electron.ContextMenuParams) => void) | undefined;
    // SAFETY: attachEditContextMenu only subscribes to context-menu here.
    attachEditContextMenu({ on: (_name: string, next: typeof listener) => { listener = next; } } as WebContents);
    // SAFETY: The menu reads only these params for a link.
    const menuParams = { editFlags: {}, isEditable: false, misspelledWord: '', dictionarySuggestions: [], selectionText: '', linkURL: '', ...params } as Electron.ContextMenuParams;
    // SAFETY: The menu never reads the event.
    listener?.({} as Electron.Event, menuParams);
  }

  it('offers a link to the system browser', () => {
    const shown = captureMenu();
    rightClick({ linkURL: 'https://github.com/acme/app/pull/12' });
    expect(shown.template.map(item => item.label)).toEqual(['Open in System Browser', 'Copy Link']);
  });

  it('shows no menu for a link to a local program or file', () => {
    vi.mocked(Menu.buildFromTemplate).mockClear();
    rightClick({ linkURL: 'file:///Applications/Calculator.app' });
    expect(Menu.buildFromTemplate).not.toHaveBeenCalled();
  });
});

describe('installApplicationMenu: View › Zoom', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  afterEach(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });

  it('zooms Pane\'s window, never the focused page, and shows ⌘= for Zoom In (T-125)', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    let template: MenuItemConstructorOptions[] = [];
    vi.mocked(Menu.buildFromTemplate).mockImplementationOnce((built) => {
      // SAFETY: installApplicationMenu passes only constructor options, never built MenuItems.
      template = built as MenuItemConstructorOptions[];
      // SAFETY: installApplicationMenu hands the built menu to setApplicationMenu unread.
      return {} as Electron.Menu;
    });
    const onZoom = vi.fn();
    installApplicationMenu({ isPackaged: true, onAction: vi.fn(), onZoom, onQuitAndStopAgents: vi.fn() });

    const viewItems = template.find(menu => menu.label === 'View')?.submenu;
    // SAFETY: View's submenu is an array of constructor options in nativeMenus.ts.
    const items = viewItems as MenuItemConstructorOptions[];
    const item = (label: string) => items.find(entry => entry.label === label);
    expect(items.some(entry => entry.role === 'zoomIn' || entry.role === 'zoomOut' || entry.role === 'resetZoom')).toBe(false);
    expect(item('Zoom In')?.accelerator).toBe('CmdOrCtrl+=');
    expect(item('Zoom Out')?.accelerator).toBe('CmdOrCtrl+-');
    expect(item('Actual Size')?.accelerator).toBe('CmdOrCtrl+Shift+0');
    click(item('Zoom In'));
    click(item('Zoom Out'));
    click(item('Actual Size'));
    expect(onZoom.mock.calls).toEqual([['in'], ['out'], ['reset']]);
  });
});
