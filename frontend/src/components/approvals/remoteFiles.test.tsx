import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NOTIFY_SUMMARY_CSP, type NotifyItem } from '../../../../shared/types/notify';
import { MachineFileFrame, SummaryView } from './ApprovalColumn';
import { MachineDocView } from './MachineContext';
import { linkedFileReadsHere, readMachineDoc } from './machineDoc';
import { readSummaryPage } from './summaryPage';

const remote: NotifyItem = {
  id: 'mini:q7', machineId: 'mini', machine: 'tylers-mac-mini', ui: 'approve', title: 'Approve the plan?', state: 'waiting', createdAt: 1,
  source: { name: 'planner', agent: 'Claude' },
  links: [{ label: 'Plan draft', path: '/work/bundle/plan.html' }],
};
const local: NotifyItem = { ...remote, id: 'q7', machineId: 'local', machine: 'MacBook' };

const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const stubRead = (read: (machineId: string, channel: string, args: unknown[]) => Promise<{ machineId: string; data: unknown }>) => {
  const spy = vi.fn(read);
  vi.stubGlobal('window', { electronAPI: { machines: { read: spy, retry: vi.fn(async () => undefined) } } });
  return spy;
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('an approval from another machine opens its files here', () => {
  it('local: a local approval in the local view still opens in this computer\'s document viewer', () => {
    expect(linkedFileReadsHere(local, 'local')).toBe(true);
    expect(linkedFileReadsHere({ machineId: undefined }, 'local')).toBe(true);
  });

  it('remote reference: read from the approval\'s machine, in the All machines view too', async () => {
    expect(linkedFileReadsHere(remote, 'local')).toBe(false);
    expect(linkedFileReadsHere(local, 'mini')).toBe(false);
    const read = stubRead(async (machineId) => ({ machineId, data: { kind: 'html', html: '<h1>Plan</h1>', path: '/work/bundle/plan.html' } }));
    expect(await readMachineDoc(remote, '/work/bundle/plan.html')).toEqual({ kind: 'html', html: '<h1>Plan</h1>' });
    // Only the linked path, read-only, through the read the machine already serves for its own approvals' links.
    expect(read).toHaveBeenCalledWith('mini', 'autopilot:read-doc', ['/work/bundle/plan.html', { inline: true, approval: 'q7' }]);
  });

  it('remote reference: shows like a local file, with "on <machine>" in the header', () => {
    const markup = renderToStaticMarkup(
      <MachineFileFrame item={remote} label="Plan draft">
        <MachineDocView doc={{ kind: 'html', html: '<h1>Plan</h1>' }} label="Plan draft" machine="tylers-mac-mini" />
      </MachineFileFrame>,
    );
    expect(text(markup)).toContain('Plan draft · on tylers-mac-mini');
    expect(markup).toContain('data-testid="approvals-machine-page"');
    expect(text(markup)).not.toContain('open it there');
  });

  it('a local approval\'s file names no machine', () => {
    const markup = renderToStaticMarkup(<MachineFileFrame item={local} label="Plan draft"><span /></MachineFileFrame>);
    expect(text(markup)).not.toContain(' on ');
  });

  it('an image from another machine shows as the image, fitted', () => {
    const markup = renderToStaticMarkup(<MachineDocView doc={{ kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }} label="shot.png" machine="tylers-mac-mini" />);
    expect(markup).toContain('data-testid="autopilot-image-doc"');
    expect(markup).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(markup).not.toContain('approvals-machine-text');
  });

  it('a PDF from another machine opens in the PDF viewer, never as text', () => {
    const markup = renderToStaticMarkup(<MachineDocView doc={{ kind: 'pdf', size: 2048, data: 'JVBERi0xLjQ=' }} label="report.pdf" machine="tylers-mac-mini" path="/work/report.pdf" />);
    // The viewer loads pdf.js once mounted; until then, its skeleton.
    expect(markup).toContain('Opening report.pdf');
    expect(markup).not.toContain('approvals-machine-text');
    expect(markup).not.toContain('JVBERi0xLjQ=');
  });

  it('a PDF too big to send is a card saying where to open it', () => {
    const markup = renderToStaticMarkup(<MachineDocView doc={{ kind: 'pdf', size: 14 * 1024 * 1024 }} label="Q3 report" machine="tylers-mac-mini" path="/work/report.pdf" readBytes={async () => undefined} />);
    expect(markup).toContain('data-testid="file-card"');
    expect(text(markup)).toContain('Q3 report PDF document · 14 MB report.pdf is 14 MB, more than Pane sends to another screen (8 MB). Open it on tylers-mac-mini.');
    expect(markup).not.toContain('file-card-download');
  });

  it('any other file is a card with Download, never its bytes as text', () => {
    const markup = renderToStaticMarkup(<MachineDocView doc={{ kind: 'file', size: 3 * 1024 * 1024 }} label="The build" machine="tylers-mac-mini" path="/work/out/build.zip" readBytes={async () => 'UEsD'} />);
    expect(markup).toContain('data-testid="file-card"');
    expect(text(markup)).toContain('The build Zip archive · 3 MB Download');
    expect(markup).toContain('data-testid="file-card-download"');
    expect(markup).not.toContain('approvals-machine-text');
  });

  it('a PDF from a machine with an older Pane asks to update it, and shows no bytes', () => {
    const markup = renderToStaticMarkup(<MachineDocView doc={{ kind: 'outdated-pdf' }} label="report.pdf" machine="tylers-mac-mini" onRetry={() => undefined} />);
    expect(text(markup)).toBe('report.pdf is a PDF, and the Pane on tylers-mac-mini is too old to send one. Update Pane on tylers-mac-mini, then open it again.');
    expect(markup).not.toContain('%PDF');
  });

  it('offline: a clear line with Retry', () => {
    const markup = renderToStaticMarkup(<MachineDocView doc={{ kind: 'unreachable' }} label="Plan draft" machine="tylers-mac-mini" onRetry={() => undefined} />);
    expect(text(markup)).toContain("Couldn't reach tylers-mac-mini Retry");
    // A file that's gone isn't helped by Retry.
    expect(renderToStaticMarkup(<MachineDocView doc={{ kind: 'missing' }} label="Plan draft" machine="tylers-mac-mini" onRetry={() => undefined} />)).not.toContain('Retry');
  });

  it('remote Explainer: read from its machine by that machine\'s id, shown "on <machine>"', async () => {
    const read = stubRead(async (machineId) => ({ machineId, data: { kind: 'page', path: '/work/bundle/summary.html', html: '<p>s</p>' } }));
    const page = await readSummaryPage(remote, 'dark');
    expect(read).toHaveBeenCalledWith('mini', 'notify:summary-page', ['q7', { theme: 'dark' }]);
    expect(page).toEqual({ kind: 'page', path: '/work/bundle/summary.html', html: '<p>s</p>' });
    const markup = renderToStaticMarkup(<SummaryView item={remote} page={page} onRetry={() => undefined} />);
    expect(text(markup)).toContain('summary.html · on tylers-mac-mini');
    expect(markup).toContain('data-testid="approval-summary-frame"');
  });

  it('Explainer frame: shares Pane\'s origin for find, never with scripts, and holds the policy whatever the sending Pane did', () => {
    // An older Pane on the holding machine let a commented-out <head> capture its policy.
    const page = { kind: 'page' as const, path: '/work/s.html', html: '<!doctype html><!-- <head> --><html><head><script>x()</script></head></html>' };
    const markup = renderToStaticMarkup(<SummaryView item={remote} page={page} onRetry={() => undefined} />);
    const sandbox = /sandbox="([^"]*)"/.exec(markup)?.[1].split(/\s+/) ?? [];
    expect(sandbox).toEqual(['allow-same-origin']);
    expect(sandbox).not.toContain('allow-scripts');
    const srcdoc = /srcDoc="([^"]*)"/i.exec(markup)?.[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&') ?? '';
    expect(srcdoc).toBe(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${NOTIFY_SUMMARY_CSP}"><!-- <head> --><html><head><script>x()</script></head></html>`);
  });

  it('remote Explainer offline: the reason, with Retry', async () => {
    stubRead(async () => { throw new Error('tylers-mac-mini is offline'); });
    const page = await readSummaryPage(remote, 'light');
    expect(page.kind).toBe('failed');
    expect(text(renderToStaticMarkup(<SummaryView item={remote} page={page} onRetry={() => undefined} />))).toMatch(/offline Retry/);
  });
});
