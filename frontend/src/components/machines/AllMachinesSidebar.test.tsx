import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const text = (html: string) => html.replace(/<[^>]+>/g, '');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MachineOfflineBanner', () => {
  it('says when the machine went offline, that its rows are from then, and offers Retry', async () => {
    // The sidebar's stores read localStorage when they load.
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    const { MachineOfflineBanner } = await import('./AllMachinesSidebar');
    const markup = renderToStaticMarkup(
      // No zone suffix: parsed as local time, so it reads 9:14 in any time zone.
      <MachineOfflineBanner machine={{ id: 'build', name: 'build-box', os: 'Linux', slot: 1, letters: 'B' }} since="2026-10-30T09:14:00" onRetry={() => undefined} onDismiss={() => undefined} />,
    );

    // The machine's letter mark leads, hidden from screen readers.
    expect(markup).toMatch(/<span aria-hidden="true"[^>]*data-testid="machine-mark"[^>]*><span[^>]*>B<\/span><\/span>/);
    expect(text(markup)).toMatch(/^Bbuild-box went offline at 9:14\b.*Its rows are from then\.Retry$/);
    // The × has no text, so it says what it closes.
    expect(markup).toContain('aria-label="Dismiss: build-box went offline"');
  // The first import of the sidebar loads its whole store graph: 2-3 s when the full suite runs in parallel.
  }, 15_000);
});

describe('AwayMachineLine', () => {
  const machine = { id: 'macbook', name: 'MacBook', os: 'macOS' as const, slot: 2, letters: 'M' };

  it('is one line: the machine, since when it has been offline, and how many Sessions it folds', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    const { AwayMachineLine } = await import('./AllMachinesSidebar');
    const { formatOfflineSince } = await import('../../utils/offlineSince');
    // No zone suffix: local time, so it reads 3:10 in any time zone.
    const since = '2026-10-30T15:10:00';
    const today = new Date('2026-10-30T18:00:00');
    // 3:10 PM or 15:10, as this computer's clock is set.
    expect(formatOfflineSince(since, today)).toMatch(/^(3|15):10\b/);
    // A clock time alone would read as today's.
    const nextDay = formatOfflineSince(since, new Date('2026-10-31T08:00:00'));
    expect(nextDay).toContain('30');
    expect(nextDay).not.toContain('3:10');
    expect(formatOfflineSince(null, today)).toBe('an unknown time');

    const closed = renderToStaticMarkup(<AwayMachineLine machine={machine} since={since} count={12} noun="Session" expanded={false} onToggle={() => undefined}><p>its rows</p></AwayMachineLine>);
    expect(text(closed)).toBe(`MacBook · offline since ${formatOfflineSince(since)} · 12 SessionsM`);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('data-presence="struck"');

    const open = renderToStaticMarkup(<AwayMachineLine machine={machine} since={since} count={1} noun="Session" expanded onToggle={() => undefined}><p>its rows</p></AwayMachineLine>);
    expect(text(open)).toBe(`MacBook · offline since ${formatOfflineSince(since)} · 1 SessionMits rows`);
    expect(open).toMatch(/aria-expanded="true" aria-label="Collapse MacBook, offline since [^"]+, 1 Session"/);
  }, 15_000);

  it('under a project it counts that project\'s Panes, names the project to a screen reader, and has its own place in the sidebar', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    const { AwayMachineLine } = await import('./AllMachinesSidebar');
    const { formatOfflineSince } = await import('../../utils/offlineSince');
    const since = '2026-10-30T15:10:00';
    const line = (count: number) => renderToStaticMarkup(
      <AwayMachineLine machine={machine} since={since} count={count} noun="Pane" project={{ key: 'repo:github.com/acme/blog', name: 'blog' }} expanded={false} onToggle={() => undefined} />,
    );

    expect(text(line(3))).toBe(`MacBook · offline since ${formatOfflineSince(since)} · 3 PanesM`);
    expect(text(line(1))).toBe(`MacBook · offline since ${formatOfflineSince(since)} · 1 PaneM`);
    expect(line(3)).toMatch(/aria-label="Expand MacBook in blog, offline since [^"]+, 3 Panes"/);
    // Two projects can each fold the same machine, and the Sessions list a third time.
    expect(line(3)).toContain('data-sidebar-key="machine-away-macbook-repo:github.com/acme/blog"');
    expect(line(3)).toContain('data-testid="all-machines-away-panes"');
  }, 15_000);
});
