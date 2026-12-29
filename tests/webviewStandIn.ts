export interface WebPageStub { title: string; html: string }
type LinkedAnswer = { kind: 'page'; path: string; html: string } | { kind: 'refused'; message: string };
interface GuestEvent { channel?: string; args?: Array<{ kind: string; url?: string; href?: string; swap?: boolean }> }

/** An iframe in each <webview>, with the few Electron methods the page area uses. */
export function standInForWebviews({ web, answers, outdated }: { web: Record<string, WebPageStub>; answers: Record<string, LinkedAnswer>; outdated: boolean }): void {
  const pages = new Map<string, string>();
  window.electronAPI.approvalPages = {
    register: async (html: string) => { const url = `pane-page://${pages.size}/`; pages.set(url, html); return url; },
    release: async () => undefined,
  };
  const read = window.electronAPI.machines.read;
  const linked = async (args: unknown[]) => {
    if (outdated) throw new Error("Error invoking remote method 'machines:read': Error [ERR_HOST_OUTDATED]: studio runs an older Pane that does not have this command (notify:linked-page).");
    // SAFETY: the renderer sends `[approval, page, { href }]`.
    return { data: answers[(args[2] as { href: string }).href] };
  };
  // SAFETY: every other channel goes to the mock's own read with the caller's arguments unchanged.
  window.electronAPI.machines.read = ((machine: string, channel: string, args: unknown[]) => (channel === 'notify:linked-page' ? linked(args) : read(machine as never, channel as never, args as never))) as typeof read;
  const create = document.createElement.bind(document);
  // SAFETY: returns what the real createElement returns, with a <webview>'s methods added.
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const element = create(tag, options);
    if (tag !== 'webview') return element;
    // SAFETY: createElement('iframe') is an iframe.
    const frame = create('iframe') as HTMLIFrameElement;
    frame.style.cssText = 'flex:1;width:100%;border:0';
    element.append(frame);
    const visited: string[] = [];
    let at = -1;
    const url = () => visited[at] ?? '';
    const tell = (type: string, extra: GuestEvent = {}) => element.dispatchEvent(Object.assign(new Event(type), extra));
    const load = () => {
      const [address, part] = url().split('#');
      frame.srcdoc = pages.get(address) ?? web[address]?.html ?? '';
      frame.onload = () => {
        const doc = frame.contentDocument!;
        doc.documentElement.className = document.documentElement.classList.contains('dark') ? 'dark' : '';
        if (part) doc.getElementById(part)?.scrollIntoView();
        doc.addEventListener('click', (event) => {
          // SAFETY: a click's target in these pages is an element.
          const href = (event.target as Element).closest('a')?.getAttribute('href');
          if (!href) return;
          event.preventDefault();
          if (!address.startsWith('pane-page:')) { visited.splice(at + 1, visited.length, href); at += 1; load(); return; }
          tell('ipc-message', { channel: 'pane-approval-page', args: [/^[a-z]+:/.test(href) ? { kind: 'open-link', url: href, swap: event.metaKey || event.ctrlKey } : { kind: 'open-page', href }] });
        });
        tell('dom-ready');
        tell('did-navigate');
      };
    };
    const set = element.setAttribute.bind(element);
    element.setAttribute = (name: string, value: string) => {
      set(name, value);
      if (name === 'src') { visited.push(value); at = visited.length - 1; load(); }
    };
    return Object.assign(element, {
      getURL: url, getTitle: () => web[url()]?.title ?? '', getWebContentsId: () => 1, setAudioMuted: (muted: boolean) => { element.dataset.muted = String(muted); },
      canGoBack: () => at > 0, canGoForward: () => at < visited.length - 1,
      goBack: () => { at -= 1; load(); }, goForward: () => { at += 1; load(); },
      executeJavaScript: async () => undefined, insertCSS: async () => '', removeInsertedCSS: async () => undefined,
      findInPage: () => 1, stopFindInPage: () => undefined,
    });
  }) as typeof document.createElement;
}
