import { describe, expect, it } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import type { SessionFile } from '@shared/types/sessionFiles';

import { approvalFile, askAbout, factsLine, fileFacts, fileKey, fileMachine, fileRows, fileWords, gridColumns, isFarLocalPage, isGitHubPageRoute, previewsLive, shownFiles } from './sessionFiles';

const file = (over: Partial<SessionFile>): SessionFile => ({ label: 'Plan', kind: 'page', path: '/w/plan.html', machine: 'studio', ...over });
const item = (over: Partial<NotifyItem> = {}): NotifyItem => ({ id: 'n1', ui: 'approve', title: 'Ship?', state: 'waiting', createdAt: 5, source: { name: 'lead', agent: 'Claude', paneId: 'p1' }, ...over });
// SAFETY: fileMachine reads only these three fields.
const profile = (id: string, label: string, tailnetMachine?: string) => ({ id, label, tailnetMachine }) as RemotePaneConnectionProfile;

describe('the files a Session shows', () => {
  it('leaves out only workers\' status JSON', () => {
    const status = ['/p/sessions/s1/status/builder.json', 'C:\\p\\sessions\\s1\\status\\builder.json', '/w/.agent/status.json', '/w/.agent/status/qa.json'];
    const others = ['/w/package.json', '/w/status.json', '/w/public/api/status.json', '/w/http-status-codes.json', '/w/src/status/labels.json', '/w/status.md'];
    expect(shownFiles([...status, ...others].map(path => file({ kind: 'other', path }))).map(shown => shown.path)).toEqual(others);
  });

  it('goes by section, in the order the computer gave within one', () => {
    const files = [file({ kind: 'pr', path: undefined, url: 'https://x/pull/1' }), file({ path: '/a.html' }), file({ kind: 'mockup', path: '/m.png' }), file({ path: '/b.html' })];
    expect(shownFiles(files).map(fileKey)).toEqual([':/a.html', ':/b.html', ':/m.png', 'https://x/pull/1']);
  });

  it('tells the same path on two computers apart', () => {
    expect(fileKey(file({ elsewhere: true, machine: 'mini' }))).not.toBe(fileKey(file({})));
  });
});

describe('rows', () => {
  it('has none for no files, and one tile line for one', () => {
    expect(fileRows([], 'grid', 2)).toEqual([]);
    expect(fileRows([file({})], 'grid', 2).map(row => row.kind)).toEqual(['label', 'tiles']);
  });

  it('puts a hundred files in lines of two, every key its own', () => {
    const files = Array.from({ length: 100 }, (_, index) => file({ path: `/${index}.html` }));
    const rows = fileRows(files, 'grid', 2);
    expect(rows).toHaveLength(51);
    expect(new Set(rows.map(row => row.key)).size).toBe(51);
    expect(rows[0]).toMatchObject({ title: 'Pages', count: 100, first: true });
  });

  it('marks each list section\'s ends, and only the first heading carries the toggle', () => {
    const rows = fileRows([file({ path: '/a.html' }), file({ path: '/b.html' }), file({ kind: 'mockup', path: '/m.png' })], 'list', 2);
    expect(rows.map(row => (row.kind === 'tiles' ? null : row.kind === 'label' ? row.first : [row.first, row.last]))).toEqual([true, [true, false], [false, true], false, [true, true]]);
  });

  it('is two columns on a phone and more beside the list on an iPad', () => {
    expect([gridColumns(0), gridColumns(390), gridColumns(820)]).toEqual([2, 2, 3]);
  });
});

describe('what a file is called', () => {
  it.each([
    [{}, 'Page'],
    [{ path: undefined, url: 'https://www.example.com/a' }, 'example.com'],
    [{ kind: 'pr' as const, path: undefined, url: 'https://x/pull/1' }, 'Pull request'],
    [{ kind: 'mockup' as const, path: '/a.png' }, 'Screenshot'],
    [{ kind: 'mockup' as const, path: '/a.png', label: 'Mock-up of Home' }, 'Mock-up'],
    [{ kind: 'mockup' as const, path: '/a.html' }, 'Mock-up'],
    [{ kind: 'other' as const, path: '/a.md' }, 'Markdown'],
  ])('%o is %s', (over, words) => expect(fileWords(file(over))).toBe(words));

  it('says what it is when nobody is recorded for it', () => {
    expect(fileFacts(file({}), 0, false)).toEqual({ lead: 'Page' });
    expect(fileFacts(file({ addedBy: 'reviewer' }), 0, false)).toEqual({ lead: 'reviewer' });
  });

  it('names an orchestrator by its role, then the time, also from an approval', () => {
    const now = 60 * 60_000;
    const listed = file({ addedBy: 'Spring sale orchestrator', addedAt: now - 5 * 60_000 });
    expect(fileFacts(listed, now, false)).toEqual({ lead: 'orchestrator', time: '5m' });
    expect(factsLine(fileFacts(listed, now))).toBe('Page · orchestrator · 5m');
    const asked = approvalFile(item({ source: { name: 'Session: Spring sale', agent: 'Claude', session: { id: 's1', name: 'Spring sale', paneId: 'p1', orchestrator: true } } }), { label: 'Plan', path: '/w/plan.html' }, 'studio');
    expect(fileFacts(asked!, 5, false)).toEqual({ lead: 'orchestrator', time: 'now' });
  });

  it('asks about it by name and place, with the computer when it is another', () => {
    expect(askAbout(file({}))).toBe('About Plan (/w/plan.html):');
    expect(askAbout(file({ elsewhere: true, machine: 'mini' }))).toBe('About Plan (/w/plan.html on mini):');
    expect(askAbout(file({ label: 'https://x.dev', path: undefined, url: 'https://x.dev' }))).toBe('About https://x.dev:');
  });
});

describe('where a file is', () => {
  const here = profile('1', 'Studio');
  it('finds another saved computer by its label or Tailscale name, and says when there is none', () => {
    const mini = profile('2', 'Mini', 'mac-mini');
    expect(fileMachine(file({}), here, [here, mini])).toBe(here);
    expect(fileMachine(file({ elsewhere: true, machine: 'Mac mini' }), here, [here, mini])).toBe(mini);
    expect(fileMachine(file({ elsewhere: true, machine: 'mini' }), here, [here, mini])).toBe(mini);
    expect(fileMachine(file({ elsewhere: true, machine: 'other' }), here, [here, mini])).toBeNull();
  });

  it('knows a local address only means something on its own computer', () => {
    const page = file({ path: undefined, url: 'http://localhost:5173/' });
    expect(isFarLocalPage(page)).toBe(false);
    expect(isFarLocalPage({ ...page, elsewhere: true })).toBe(true);
    expect(isFarLocalPage(file({ path: undefined, url: 'https://example.com', elsewhere: true }))).toBe(false);
  });
});

describe('an approval\'s attachment', () => {
  it('is a file with its approval and Pane on this computer', () => {
    expect(approvalFile(item(), { label: 'Plan', path: '/w/plan.html' }, 'studio')).toEqual({ label: 'Plan', kind: 'page', path: '/w/plan.html', addedBy: 'lead', addedAt: 5, machine: 'studio', approval: 'n1', paneId: 'p1' });
    expect(approvalFile(item(), { label: 'PR', url: 'https://github.com/a/b/pull/3' }, 'studio')).toMatchObject({ kind: 'pr', paneId: 'p1' });
  });

  it('is elsewhere, with no approval or Pane this computer knows, when it or its card is', () => {
    const linked = approvalFile(item(), { label: 'Plan', path: '/w/plan.html', machine: 'mini' }, 'studio');
    expect(linked).toMatchObject({ machine: 'mini', elsewhere: true });
    expect(linked).not.toHaveProperty('paneId');
    const card = approvalFile(item({ machineId: 'm2', machine: 'mini' }), { label: 'Plan', path: '/w/plan.html' }, 'studio');
    expect(card).toMatchObject({ machine: 'mini', elsewhere: true });
    expect(card).not.toHaveProperty('approval');
    // A file here, on a card from there.
    const back = approvalFile(item({ machineId: 'm2', machine: 'mini' }), { label: 'Plan', path: '/w/plan.html', machine: 'studio' }, 'studio');
    expect(back).not.toHaveProperty('elsewhere');
    expect(back).not.toHaveProperty('approval');
  });

  it('is nothing for a tab or another approval', () => {
    expect(approvalFile(item(), { label: 'Tab', panel: 't', pane: 'p', url: 'pane://open' }, 'studio')).toBeNull();
    expect(approvalFile(item(), { label: 'Q-2', approval: 'n2' }, 'studio')).toBeNull();
  });
});

describe('which link tiles load their page before a tap', () => {
  it('loads any page on iOS', () => {
    expect(previewsLive('https://example.com/report.pdf', 'ios')).toBe(true);
  });

  it('loads only GitHub pull request and issue pages on Android', () => {
    const live = ['https://github.com/greenfield-inc/Pane/pull/2142', 'https://github.com/greenfield-inc/Pane/pull/2142/files', 'https://github.com/a/b/issues/7#issuecomment-1', 'https://github.com/a/b/pull/3?w=1'];
    const iconOnly = ['https://example.com/', 'https://github.com/a/b/pull/3.diff', 'https://github.com/a/b/pull/3/commits/abc.patch', 'https://github.com/a/b/releases/download/v1/app.zip', 'https://github.com.evil.example/a/b/pull/3', 'http://github.com/a/b/pull/3'];
    expect(live.filter(url => previewsLive(url, 'android'))).toEqual(live);
    expect(iconOnly.filter(url => previewsLive(url, 'android'))).toEqual([]);
  });
});

describe('a GitHub pull request or issue page address', () => {
  it('is exactly one owner, repository and numbered pull request or issue on github.com', () => {
    const pages = ['https://github.com/greenfield-inc/Pane/pull/2142', 'https://github.com/a/b/pull/3/', 'https://github.com/a/b/pull/3/checks', 'https://github.com/a/b.js/issues/7?q=1#top'];
    expect(pages.filter(isGitHubPageRoute)).toEqual(pages);
  });

  it('is nothing a browser could turn into another page', () => {
    const others = [
      'https://github.com/a/../pull/3', 'https://github.com/./b/pull/3', 'https://github.com/a/b/pull/3/../../releases/download/v1/x.zip',
      'https://github.com/a%2Fb/c/pull/3', 'https://github.com/a/b\\pull/3', 'https://github.com:443/a/b/pull/3', 'https://user@github.com/a/b/pull/3',
      'https://github.com@evil.example/a/b/pull/3', 'https://GITHUB.com/a/b/pull/3', 'https://github.com/a/b/pull/03', 'https://github.com/a/b/pull/3/files/x',
      'https://github.com/a/b/issues/3/files', 'https://github.com/a/b/pull/3.patch', 'https://github.com/a/b', 'https://gist.github.com/a/b/pull/3',
    ];
    expect(others.filter(isGitHubPageRoute)).toEqual([]);
  });
});
