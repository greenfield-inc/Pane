/** What a board's link opens on the phone; a file on the computer has nothing to open here. */
export type BoardLinkTarget = { kind: 'web'; url: string } | { kind: 'pane'; paneId: string; panelId?: string };

/** The links an agent writes: web pages open in the browser, `pane://open?pane=<id>` opens that Pane. */
export function linkTarget(link: string | undefined): BoardLinkTarget | undefined {
  if (!link) return undefined;
  if (/^https?:\/\//i.test(link)) return { kind: 'web', url: link };
  const query = /^pane:\/\/open\/?\?([^#]*)/.exec(link)?.[1];
  const params = new URLSearchParams(query ?? '');
  const paneId = params.get('pane');
  const panelId = params.get('panel');
  if (!paneId) return undefined;
  return panelId ? { kind: 'pane', paneId, panelId } : { kind: 'pane', paneId };
}
