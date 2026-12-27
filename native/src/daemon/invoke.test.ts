import { describe, expect, it } from 'vitest';

import { invokeChannel, readChannel } from './invoke';

function clientReturning(result: unknown) {
  return { invoke: async () => result };
}

describe('the Session list', () => {
  const LIST = 'orchestration-sessions:list';
  /** What reaches the host for a read of `channel`, over the live connection and to another computer. */
  async function sentFor(channel: string, args?: unknown[]) {
    const sent: unknown[] = [];
    const client = {
      invoke: async (...call: unknown[]) => { sent.push(call); return null; },
      read: async (...call: unknown[]) => { sent.push(call.slice(0, 2)); return null; },
    };
    await invokeChannel(client, channel, args);
    await readChannel(client, channel, args);
    return sent;
  }

  it('is read without every Session\'s activity log, however it is read', async () => {
    expect(await sentFor(LIST)).toEqual([[LIST, [{ summary: true }]], [LIST, [{ summary: true }]]]);
    expect(await sentFor(LIST, [])).toEqual([[LIST, [{ summary: true }]], [LIST, [{ summary: true }]]]);
  });

  it('leaves other channels and named arguments alone', async () => {
    expect(await sentFor(LIST, [{ summary: false }])).toEqual([[LIST, [{ summary: false }]], [LIST, [{ summary: false }]]]);
    expect(await sentFor('sessions:get-all-with-projects')).toEqual([['sessions:get-all-with-projects', []], ['sessions:get-all-with-projects', []]]);
  });
});

describe('invokeChannel', () => {
  it('unwraps an IPC-style { success, data } result', async () => {
    const projects = [{ id: 1, name: 'Pane' }];
    await expect(invokeChannel(clientReturning({ success: true, data: projects }), 'sessions:get-all-with-projects'))
      .resolves.toEqual(projects);
  });

  it('turns an IPC-style failure into an error with the host message', async () => {
    await expect(invokeChannel(clientReturning({ success: false, error: 'Session not found' }), 'sessions:get', ['x']))
      .rejects.toThrow('Session not found');
  });

  it('passes plain results through', async () => {
    await expect(invokeChannel(clientReturning(['main', 'dev']), 'projects:list-branches')).resolves.toEqual(['main', 'dev']);
    await expect(invokeChannel(clientReturning(null), 'panels:getActive')).resolves.toBeNull();
  });

  it('preserves domain data and errors without a boolean IPC envelope marker', async () => {
    const view = { panelId: 'panel-a', error: 'Provider authentication expired', running: false };
    await expect(invokeChannel(clientReturning(view), 'panels:get', ['panel-a'])).resolves.toEqual(view);
  });
});
