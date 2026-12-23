import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_TRAIL, linkName, pageTrailReducer, readLinkedPage, type PageStep } from './pageTrail';

const page = (href: string): PageStep => ({ kind: 'page', href, source: { kind: 'summary' } });
const web: PageStep = { kind: 'web', url: 'https://example.com/' };

describe('Back and Forward in an approval\'s page', () => {
  it('goes page, page, web, back to the first, and forward again', () => {
    let trail = pageTrailReducer(EMPTY_TRAIL, { type: 'open', from: 0, step: page('b.html') });
    trail = pageTrailReducer(trail, { type: 'open', from: 1, step: web });
    expect(trail.at).toBe(2);
    for (const at of [1, 0, 0]) {
      trail = pageTrailReducer(trail, { type: 'back' });
      expect(trail.at).toBe(at);
    }
    // The pages left are the same ones, still loaded, for Forward.
    expect(trail.steps).toHaveLength(2);
    for (const at of [1, 2, 2]) {
      trail = pageTrailReducer(trail, { type: 'forward' });
      expect(trail.at).toBe(at);
    }
  });

  it('a new link drops the pages ahead, under a new id', () => {
    const one = pageTrailReducer(EMPTY_TRAIL, { type: 'open', from: 0, step: page('b.html') });
    const two = pageTrailReducer(pageTrailReducer(one, { type: 'back' }), { type: 'open', from: 0, step: page('c.html') });
    expect(two.steps).toMatchObject([{ href: 'c.html' }]);
    expect(two.steps[0].id).not.toBe(one.steps[0].id);
  });

  it('a double-click opens one page: the second click comes from the page already left', () => {
    const one = pageTrailReducer(EMPTY_TRAIL, { type: 'open', from: 0, step: page('b.html') });
    expect(pageTrailReducer(one, { type: 'open', from: 0, step: page('b.html') })).toBe(one);
  });

  it('names a page by its file', () => {
    expect(linkName('../plan/Release%20notes.html#part')).toBe('Release notes.html');
    expect(linkName('%E0%A4%A')).toBe('Linked page');
  });
});

describe('reading a linked page from the computer that holds the approval', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const step = { kind: 'page', href: 'b.html', source: { kind: 'summary' } } as const;
  const stubRead = (read: () => Promise<object>) => {
    const spy = vi.fn(read);
    vi.stubGlobal('window', { electronAPI: { machines: { read: spy }, notify: {} } });
    return spy;
  };

  it('asks that computer, by its own id for the approval, and shows its refusal as it said it', async () => {
    const read = stubRead(async () => ({ data: { kind: 'refused', message: 'Pane won\'t open b.html: it\'s outside.' } }));
    expect(await readLinkedPage({ id: 'mini:q7', machineId: 'mini' }, step, 'build-box')).toEqual({ kind: 'refused', message: 'Pane won\'t open b.html: it\'s outside.' });
    expect(read).toHaveBeenCalledWith('mini', 'notify:linked-page', ['q7', { kind: 'summary' }, { href: 'b.html' }]);
  });

  it('says an older Pane needs updating, and an unreachable one is unreachable', async () => {
    stubRead(async () => { throw new Error('Error invoking remote method \'machines:read\': Error [ERR_HOST_OUTDATED]: build-box runs an older Pane that does not have this command (notify:linked-page). Nothing was changed. Next: Update Pane on build-box'); });
    expect(await readLinkedPage({ id: 'q7', machineId: 'mini' }, step, 'build-box')).toEqual({ kind: 'refused', message: expect.stringContaining('Update Pane there') });
    stubRead(async () => { throw new Error('socket closed'); });
    expect(await readLinkedPage({ id: 'q7', machineId: 'mini' }, step, 'build-box')).toEqual({ kind: 'refused', message: expect.stringContaining('Couldn\'t reach build-box') });
  });
});
