import { describe, expect, it, vi } from 'vitest';
import type { QuitBehavior } from '../../../../shared/types/config';
import { QuitController, type QuitAnswer, type RunningWork } from './quitController';

function setup(options: { behavior?: QuitBehavior; running?: RunningWork; answer?: QuitAnswer } = {}) {
  const happened: string[] = [];
  const ask = vi.fn(async (_running: RunningWork, _signal: AbortSignal): Promise<QuitAnswer> => options.answer ?? 'cancel');
  const controller: QuitController = new QuitController({
    behavior: () => options.behavior ?? 'ask',
    running: async () => options.running ?? { agents: 2, programs: 0 },
    ask,
    stayInBackground: () => { happened.push('background'); },
    // Electron answers app.quit() with before-quit, which asks the controller again.
    quit: () => { happened.push(controller.request() ? 'shut down' : 'asked twice'); },
  });
  const settled = () => new Promise(resolve => setImmediate(resolve));
  return { controller, happened, ask, settled };
}

describe('QuitController', () => {
  it.each([
    { behavior: 'ask', running: { agents: 2, programs: 0 }, answer: 'keep-running', outcome: ['background'] },
    { behavior: 'ask', running: { agents: 0, programs: 1 }, answer: 'stop', outcome: ['shut down'] },
    { behavior: 'ask', running: { agents: 1, programs: 0 }, answer: 'cancel', outcome: [] },
    { behavior: 'ask', running: { agents: 0, programs: 0 }, answer: undefined, outcome: ['shut down'] },
    { behavior: 'keep-running', running: { agents: 2, programs: 0 }, answer: undefined, outcome: ['background'] },
    { behavior: 'keep-running', running: { agents: 0, programs: 0 }, answer: undefined, outcome: ['background'] },
    { behavior: 'stop-agents', running: { agents: 2, programs: 0 }, answer: undefined, outcome: ['shut down'] },
  ] as const)('when set to $behavior with $running.agents agents and $running.programs programs, answering $answer ends in $outcome', async ({ behavior, running, answer, outcome }) => {
    const { controller, happened, ask, settled } = setup({ behavior, running, answer });

    expect(controller.request()).toBe(false);
    await settled();

    expect(happened).toEqual(outcome);
    expect(ask).toHaveBeenCalledTimes(answer ? 1 : 0);
  });

  it.each(['ask', 'keep-running'] as const)('lets a logout, update or kill through at once when set to %s', async (behavior) => {
    const { controller, happened, ask, settled } = setup({ behavior });

    controller.approve();

    expect(controller.request()).toBe(true);
    await settled();
    expect(ask).not.toHaveBeenCalled();
    expect(happened).toEqual([]);
  });

  it('asks once while the question is open, and a logout closes it', async () => {
    const { controller, happened, ask, settled } = setup();
    let signal: AbortSignal | undefined;
    ask.mockImplementation((_running, abort) => {
      signal = abort;
      return new Promise(resolve => abort.addEventListener('abort', () => resolve('cancel')));
    });

    controller.request();
    await settled();
    controller.request();
    await settled();
    expect(ask).toHaveBeenCalledTimes(1);

    controller.approve();
    expect(signal?.aborted).toBe(true);
    expect(controller.request()).toBe(true);
    await settled();
    expect(happened).toEqual([]);
  });

  it('asks again after an approved quit was cancelled', async () => {
    const { controller, ask, settled } = setup();

    controller.approve();
    controller.cancel();

    expect(controller.request()).toBe(false);
    await settled();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks again when the first question failed to open', async () => {
    const { controller, ask, settled } = setup();
    ask.mockRejectedValueOnce(new Error('no window'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    controller.request();
    await settled();
    controller.request();
    await settled();

    expect(ask).toHaveBeenCalledTimes(2);
  });
});
