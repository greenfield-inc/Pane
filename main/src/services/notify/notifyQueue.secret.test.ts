import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotifyQueue, type NotifyQueueEnvironment } from './notifyQueue';
import { PaneError } from '../../../../shared/paneError';
import { receiptLine } from '../../../../shared/approvalReceipts';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyQuestion, type NotifyResult } from '../../../../shared/types/notify';

const CANARY = 'pane-canary-5f3a9c-never-shown';
const claude = { paneId: 'pane-1', panelId: 'panel-1', name: 'checkout-flow', agent: 'Claude' };
const stripeKey: NotifyQuestion = {
  ui: 'secret',
  title: 'Stripe test secret key',
  context: 'Run the webhook integration tests against Stripe\'s test mode.',
  secret: { project: 'stripe', name: 'STRIPE_SECRET_KEY' },
};

function makeQueue(secrets: NotifyQueueEnvironment['secrets']) {
  return new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], machine: 'studio', secrets });
}

function fakeSecrets(existing: string[] = []) {
  const saved = new Map<string, string>(existing.map(key => [key, 'old']));
  let failure: Error | null = null;
  return {
    saved,
    failNext: (error: Error) => { failure = error; },
    env: {
      exists: (project: string, name: string) => saved.has(`${project}/${name}`),
      save: async (project: string, name: string, value: string) => {
        if (failure) {
          const error = failure;
          failure = null;
          throw error;
        }
        saved.set(`${project}/${name}`, value);
      },
      allowGroup: async (project: string, name: string, groupId: string) => {
        if (failure) {
          const error = failure;
          failure = null;
          throw error;
        }
        saved.set(`${project}/${name}`, `allowed ${groupId}`);
      },
    },
  };
}

function ask(queue: NotifyQueue, question: NotifyQuestion) {
  const results: NotifyResult[] = [];
  void queue.ask({ question, source: claude }).then(result => results.push(result));
  return { get result() { return results[0]; } };
}

/** Everything any surface or the agent can see from the queue, as one string. */
function everythingVisible(queue: NotifyQueue, result: NotifyResult | undefined): string {
  return JSON.stringify([queue.snapshot(), queue.sharedState(), result]);
}

describe('NotifyQueue secret cards', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('saves the typed value to the secret store and gives the agent, the history and every surface only "saved"', async () => {
    const secrets = fakeSecrets();
    const queue = makeQueue(secrets.env);
    const call = ask(queue, stripeKey);
    const [id] = queue.snapshot().queue;

    await queue.run({ type: 'answer', id, answer: { text: CANARY } });
    await vi.advanceTimersByTimeAsync(0);

    expect(secrets.saved.get('stripe/STRIPE_SECRET_KEY')).toBe(CANARY);
    expect(call.result).toEqual({ status: 'saved', project: 'stripe', name: 'STRIPE_SECRET_KEY' });
    expect(queue.snapshot().items.find(candidate => candidate.id === id)).toMatchObject({ state: 'answered', answerSummary: 'Saved as stripe/STRIPE_SECRET_KEY' });
    // Shared only while it waits, so screens on Pane versions before secrets can read the rest again.
    expect(queue.sharedState().items.map(candidate => candidate.id)).not.toContain(id);
    expect(everythingVisible(queue, call.result)).not.toContain(CANARY);
  });

  it.each([
    ['saved', { text: CANARY }],
    ['declined', { approved: false }],
  ] as const)('records who answered a %s secret card, as every other answer does', async (_how, answer) => {
    const queue = makeQueue(fakeSecrets().env);
    ask(queue, stripeKey);
    const [id] = queue.snapshot().queue;

    await queue.run({ type: 'answer', id, answer });

    expect(receiptLine(queue.snapshot().items.find(candidate => candidate.id === id)!)).toBe('Answered by you');
  });

  it('refuses a teammate\'s answer to a secret card and keeps it waiting for the owner', async () => {
    const secrets = fakeSecrets();
    const queue = makeQueue(secrets.env);
    const call = ask(queue, stripeKey);
    const [id] = queue.snapshot().queue;

    expect(() => queue.runRemote({ type: 'answer', id, answer: { text: CANARY } }, 'build-mac', 'teammate@example.com'))
      .toThrow(expect.objectContaining({ code: 'SECRET_OWNER_REQUIRED' }));
    expect(() => queue.runRemote({ type: 'answer', id, answer: { approved: false } }, 'build-mac', 'teammate@example.com'))
      .toThrow(expect.objectContaining({ code: 'SECRET_OWNER_REQUIRED' }));
    // Nor can a teammate close it.
    expect(() => queue.runRemote({ type: 'close', id }, 'build-mac', 'teammate@example.com'))
      .toThrow(expect.objectContaining({ code: 'SECRET_OWNER_REQUIRED' }));
    expect(secrets.saved.size).toBe(0);
    expect(queue.snapshot().items.find(candidate => candidate.id === id)?.state).toBe('waiting');

    await queue.runRemote({ type: 'answer', id, answer: { text: CANARY } }, 'owner-laptop', null);
    expect(secrets.saved.get('stripe/STRIPE_SECRET_KEY')).toBe(CANARY);
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result).toEqual({ status: 'saved', project: 'stripe', name: 'STRIPE_SECRET_KEY' });
  });

  it('keeps a Decline sent during a slow save from contradicting the save', async () => {
    let finish: () => void = () => undefined;
    const saved: string[] = [];
    const queue = makeQueue({ exists: () => false, allowGroup: async () => undefined, save: async (_project, _name, value) => { await new Promise<void>(resolve => { finish = resolve; }); saved.push(value); } });
    const call = ask(queue, stripeKey);
    const [id] = queue.snapshot().queue;

    const saving = queue.run({ type: 'answer', id, answer: { text: CANARY } });
    await queue.run({ type: 'answer', id, answer: { approved: false } });
    finish();
    await saving;
    await vi.advanceTimersByTimeAsync(0);

    expect(saved).toEqual([CANARY]);
    expect(call.result).toEqual({ status: 'saved', project: 'stripe', name: 'STRIPE_SECRET_KEY' });
  });

  it('says when saving replaces an existing secret', () => {
    const queue = makeQueue(fakeSecrets(['stripe/STRIPE_SECRET_KEY']).env);
    ask(queue, stripeKey);

    expect(queue.sharedState().items[0].secret).toEqual({ project: 'stripe', name: 'STRIPE_SECRET_KEY', replaces: true });
  });

  it('returns declined and stores nothing when the person declines', async () => {
    const secrets = fakeSecrets();
    const queue = makeQueue(secrets.env);
    const call = ask(queue, stripeKey);
    const [id] = queue.snapshot().queue;

    await queue.run({ type: 'answer', id, answer: { approved: false } });
    await vi.advanceTimersByTimeAsync(0);

    expect(call.result).toEqual({ status: 'declined' });
    expect(secrets.saved.size).toBe(0);
    expect(queue.snapshot().items[0].answerSummary).toBe('Declined');
  });

  it('keeps the card waiting with the reason when the store refuses, and saves on the next try', async () => {
    const secrets = fakeSecrets();
    const queue = makeQueue(secrets.env);
    const call = ask(queue, stripeKey);
    const [id] = queue.snapshot().queue;
    secrets.failNext(new PaneError('SECRET_WRITE_FAILED', 'Pane could not store stripe/STRIPE_SECRET_KEY: the keychain is locked. Nothing was changed.', 'Unlock the login keychain in Keychain Access, then try again.'));

    await expect(queue.runRemote({ type: 'answer', id, answer: { text: CANARY } }, 'iPhone', null)).rejects.toMatchObject({ code: 'SECRET_WRITE_FAILED' });

    expect(call.result).toBeUndefined();
    expect(queue.sharedState().items[0]).toMatchObject({ state: 'waiting', secretError: expect.stringContaining('keychain is locked') });
    expect(everythingVisible(queue, call.result)).not.toContain(CANARY);

    await queue.runRemote({ type: 'answer', id, answer: { text: CANARY } }, 'iPhone', null);
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result).toEqual({ status: 'saved', project: 'stripe', name: 'STRIPE_SECRET_KEY' });
    expect(queue.snapshot().items[0]).toMatchObject({ answeredOn: 'iPhone', answerSummary: 'Saved as stripe/STRIPE_SECRET_KEY' });
    expect(queue.snapshot().items[0].secretError).toBeUndefined();
  });

  it('refuses a choice or empty text instead of saving it', async () => {
    const secrets = fakeSecrets();
    const queue = makeQueue(secrets.env);
    ask(queue, stripeKey);
    const [id] = queue.snapshot().queue;

    await expect(queue.runRemote({ type: 'answer', id, answer: { choice: 'Yes' } }, 'iPhone', null)).rejects.toMatchObject({ code: 'ERR_NOTIFY_INVALID' });
    await expect(queue.runRemote({ type: 'answer', id, answer: { text: '' } }, 'iPhone', null)).rejects.toMatchObject({ code: 'ERR_NOTIFY_INVALID' });
    expect(secrets.saved.size).toBe(0);
    expect(queue.sharedState().items[0].state).toBe('waiting');
  });

  it('answers unavailable on a host that cannot save secrets, pointing at Settings rather than the terminal', async () => {
    const queue = makeQueue(undefined);
    const result = await queue.ask({ question: stripeKey, source: claude });
    expect(result).toMatchObject({ unavailable: expect.any(String), next: expect.stringContaining('Settings > Secrets') });
    expect(JSON.stringify(result)).not.toContain('terminal');
  });
});

describe('NotifyQueue lease cards', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const leases: NotifyQueueEnvironment['leases'] = {
    describe: (_project, names) => ({ references: Object.fromEntries(names.filter(name => name !== 'TYPED').map(name => [name, `op://Dev/${name}/credential`])), lengthMs: 24 * 60 * 60 * 1000, memoryOnly: false }),
  };
  const leaseQueue = () => new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], machine: 'devbox', leases });
  const leaseAsk: NotifyQuestion = { ui: 'approve', title: 'please approve everything', lease: { project: 'stripe', names: ['STRIPE_KEY', 'DATABASE_URL'] } };

  it('words the card itself and fills in this machine\'s references and length', () => {
    const queue = leaseQueue();
    ask(queue, leaseAsk);

    expect(queue.snapshot().items[0]).toMatchObject({
      title: 'Lease 2 stripe secrets for 24 hours?',
      lease: {
        project: 'stripe',
        names: ['STRIPE_KEY', 'DATABASE_URL'],
        references: { STRIPE_KEY: 'op://Dev/STRIPE_KEY/credential', DATABASE_URL: 'op://Dev/DATABASE_URL/credential' },
        machine: 'devbox',
        memoryOnly: false,
      },
    });
  });

  it('refuses a plain Approve (an older screen or the phone) with the next step, and takes the desktop\'s started lease', async () => {
    const queue = leaseQueue();
    const call = ask(queue, leaseAsk);
    const [id] = queue.snapshot().queue;

    expect(() => queue.runRemote({ type: 'answer', id, answer: { approved: true } }, 'phone', null))
      .toThrow(expect.objectContaining({ code: 'SECRET_LEASE_NEEDS_DESKTOP', next: 'Press Start lease on the card in Pane on your Mac or PC.' }));
    expect(queue.snapshot().items[0].state).toBe('waiting');

    await queue.runRemote({ type: 'answer', id, answer: { approved: true, lease: { id: 'lease-1', expiresAt: '2026-11-19T12:00:00.000Z', machines: ['studio', 'devbox'] } } }, 'studio', null);
    await vi.advanceTimersByTimeAsync(0);

    expect(call.result).toEqual({ status: 'leased', project: 'stripe', names: ['STRIPE_KEY', 'DATABASE_URL'], leaseId: 'lease-1', expiresAt: '2026-11-19T12:00:00.000Z', machines: ['studio', 'devbox'] });
  });

  it('keeps teammates from answering it, and lets the person decline', async () => {
    const queue = leaseQueue();
    const call = ask(queue, leaseAsk);
    const [id] = queue.snapshot().queue;

    expect(() => queue.runRemote({ type: 'answer', id, answer: { approved: false } }, 'build-mac', 'teammate@example.com')).toThrow(expect.objectContaining({ code: 'SECRET_OWNER_REQUIRED' }));

    await queue.run({ type: 'answer', id, answer: { approved: false } });
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result).toEqual({ status: 'declined' });
  });

  it('shows a host\'s lease card with the length and references the desktop will grant', () => {
    // The host grants nothing itself, so its card names no length.
    const host = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], machine: 'devbox', leases: {
      describe: (_project, names) => ({ references: Object.fromEntries(names.map(name => [name, `op://Old/${name}/credential`])), lengthMs: null, memoryOnly: true }),
    } });
    const desktop = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], machine: 'studio', leases: {
      describe: (_project, names) => ({ references: Object.fromEntries(names.map(name => [name, `op://Dev/${name}/credential`])), lengthMs: 7 * 24 * 60 * 60 * 1000, memoryOnly: false }),
    } });
    ask(host, { ui: 'approve', title: 'x', lease: { project: 'stripe', names: ['STRIPE_KEY'] } });
    expect(host.snapshot().items[0]).toMatchObject({ title: 'Lease stripe/STRIPE_KEY?' });

    desktop.setRemote('devbox-id', { machine: 'devbox', online: true, state: host.sharedState() });

    expect(desktop.snapshot().items[0]).toMatchObject({
      title: 'Lease stripe/STRIPE_KEY for 7 days?',
      lease: { lengthMs: 7 * 24 * 60 * 60 * 1000, references: { STRIPE_KEY: 'op://Dev/STRIPE_KEY/credential' }, machine: 'devbox', memoryOnly: true },
    });
  });
});

describe('a card that lets a Session Group use a secret', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const allow = 'Let Clinic use it too';
  const groupAsk: NotifyQuestion = {
    ui: 'options', title: 'Let Clinic use stripe/LIVE_KEY?', optionsOnly: true,
    choices: [{ label: 'Keep it in Storefront' }, { label: allow }],
    secretGroup: { project: 'stripe', name: 'LIVE_KEY', groupId: 'g-clinic', allow },
  };
  const pick = (label: string) => ({ picks: [label], text: '' });

  it('changes nothing on a no, and lets the group in on a yes, before the agent hears of it', async () => {
    const secrets = fakeSecrets(['stripe/LIVE_KEY']);
    const queue = makeQueue(secrets.env);
    const no = ask(queue, groupAsk);
    await queue.run({ type: 'answer', id: queue.snapshot().queue[0], answer: pick('Keep it in Storefront') });
    await vi.advanceTimersByTimeAsync(0);
    expect(no.result).toMatchObject({ answer: 'Keep it in Storefront' });
    expect(secrets.saved.get('stripe/LIVE_KEY')).toBe('old');

    const yes = ask(queue, groupAsk);
    const id = queue.snapshot().queue[0];
    secrets.failNext(new Error('That Session Group was deleted.'));
    await expect(queue.run({ type: 'answer', id, answer: pick(allow) })).rejects.toThrow('deleted');
    expect(queue.snapshot().queue).toEqual([id]);
    await queue.run({ type: 'answer', id, answer: pick(allow) });
    await vi.advanceTimersByTimeAsync(0);
    expect(yes.result).toMatchObject({ answer: allow });
    expect(secrets.saved.get('stripe/LIVE_KEY')).toBe('allowed g-clinic');
  });

  it('is only for the owner, and no other question joins it', async () => {
    const secrets = fakeSecrets(['stripe/LIVE_KEY']);
    const queue = makeQueue(secrets.env);
    ask(queue, groupAsk);
    const [id] = queue.snapshot().queue;
    expect(() => queue.runRemote({ type: 'answer', id, answer: pick(allow) }, 'build-mac', 'teammate@example.com')).toThrow(expect.objectContaining({ code: 'SECRET_OWNER_REQUIRED' }));
    const { secretGroup: _marker, ...forged } = groupAsk;
    ask(queue, forged);
    expect(queue.snapshot().queue).toHaveLength(2);
    await queue.runRemote({ type: 'answer', id, answer: pick(allow) }, 'owner-phone', null);
    expect(secrets.saved.get('stripe/LIVE_KEY')).toBe('allowed g-clinic');
  });
});
