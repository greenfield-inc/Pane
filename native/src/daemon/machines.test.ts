import { expect, it, vi } from 'vitest';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

const sendDirect = vi.hoisted(() => vi.fn(async (..._sent: unknown[]) => ({ status: 'sent', result: { success: true, data: 'made' } })));
const whenConnected = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/features/notify/notifyActions', () => ({ sendDirect }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('./createClient', () => ({ CLIENT_LABEL: 'phone', DEVICE_LABEL: 'phone', getRuntimeId: async () => 'runtime' }));
vi.mock('./direct/checkedAddress', () => ({ machineFetch: () => undefined }));
vi.mock('./DaemonProvider', () => ({ useDaemon: () => ({ profile: { id: 'mac' }, client: { whenConnected } }) }));

const { useRepeatableCommand } = await import('./machines');
// SAFETY: only its id and label are read.
const machine = (id: string) => ({ id, label: id }) as RemotePaneConnectionProfile;

// The live connection would send it under an id nobody else knows, and a lost create could not be found again.
it.each(['mac', 'mini'])('sends a create to %s under the caller\'s own request id', async id => {
  const { send } = useRepeatableCommand(machine(id));
  await expect(send(machine(id), 'orchestration-sessions:create', [], 'lost', 1000, 'a-create')).resolves.toBe('made');
  expect(sendDirect.mock.lastCall?.[4]).toMatchObject({ requestId: 'a-create' });
});

it('waits for the live connection only on the computer the phone is on', async () => {
  await useRepeatableCommand(machine('mac')).whenConnected?.(5);
  expect(whenConnected).toHaveBeenCalledWith(5);
  expect(useRepeatableCommand(machine('mini')).whenConnected).toBeUndefined();
});
