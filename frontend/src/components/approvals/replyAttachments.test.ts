import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { replyAttachTarget, replyWithAttachments } from './replyAttachments';

const file = new File(['x'], 'shot.png', { type: 'image/png' });

describe('reply attachments (T-152)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends the words, then each copied file’s path on its own line, as a chat message does', () => {
    expect(replyWithAttachments('  Use this one  ', [{ id: 'a', name: 'shot.png', file, path: '/w/.pane/uploads/shot.png' }, { id: 'b', name: 'big.mov', file }]))
      .toBe('Use this one\n/w/.pane/uploads/shot.png');
    expect(replyWithAttachments('', [{ id: 'a', name: 'shot.png', file, path: '/w/shot.png' }])).toBe('/w/shot.png');
  });

  it('says why a reply can’t take files: outside the desktop app, another machine, or no asking Pane', () => {
    const item: Pick<NotifyItem, 'source' | 'machineId' | 'machine'> = { source: { name: 'impl', agent: 'Claude', paneId: 'p1' } };
    // Unit tests run without the desktop's preload.
    expect(replyAttachTarget(item, 'local')).toEqual({ why: expect.stringContaining('only in the desktop app') });
    vi.stubGlobal('window', { electronAPI: {} });
    expect(replyAttachTarget(item, 'local')).toEqual({ paneId: 'p1' });
    expect(replyAttachTarget({ ...item, machineId: 'm2', machine: 'mac-mini' }, 'local')).toEqual({ why: expect.stringContaining('from mac-mini') });
    expect(replyAttachTarget(item, 'm2')).toEqual({ why: expect.stringContaining('from another machine') });
    expect(replyAttachTarget({ source: { name: 'T-3', agent: 'Pane' } }, 'local')).toEqual({ why: expect.stringContaining('T-3 asked from outside a Pane') });
  });
});
