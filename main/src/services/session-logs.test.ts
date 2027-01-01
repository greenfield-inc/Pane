import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { addSessionLog, cleanupSessionLogs, clearSessionLogs, startSessionLogs, getSessionLogs } from './session-logs';

beforeEach(() => {
  vi.useFakeTimers();
  startSessionLogs('logs-test');
  startSessionLogs('other-test');
});

afterEach(() => {
  cleanupSessionLogs('logs-test');
  cleanupSessionLogs('other-test');
  // Lines are sent on one timer for every test here.
  vi.runAllTimers();
  vi.useRealTimers();
});

describe('session log retention', () => {
  it('keeps the newest 1,000 entries in arrival order', () => {
    for (let index = 0; index < 1002; index++) addSessionLog('logs-test', 'info', `line ${index}`);
    const logs = getSessionLogs('logs-test');
    expect(logs).toHaveLength(1000);
    expect(logs[0].message).toBe('line 2');
    expect(logs[999].message).toBe('line 1001');
  });

  it('evicts older chunks to stay within 1 MiB of UTF-8 text', () => {
    addSessionLog('logs-test', 'info', 'old');
    addSessionLog('logs-test', 'error', 'é'.repeat(524288));
    expect(getSessionLogs('logs-test')).toHaveLength(1);
    expect(getSessionLogs('logs-test')[0].message).toBe('é'.repeat(524288));
  });

  it('bounds a giant chunk and source without breaking Unicode', () => {
    addSessionLog('logs-test', 'info', '💡'.repeat(400000), 'script');
    const entry = getSessionLogs('logs-test')[0];
    expect(Buffer.byteLength(entry.message) + Buffer.byteLength(entry.source ?? '')).toBeLessThanOrEqual(1048576);
    expect(entry.message).not.toContain('\ufffd');
    expect(entry.message).toMatch(/^(💡)+$/u);
    addSessionLog('other-test', 'info', 'small message', 's'.repeat(2000000));
    expect(getSessionLogs('other-test')[0].source).toHaveLength(1024);
  });

  it('clears only the selected session and permits fresh output', () => {
    addSessionLog('logs-test', 'info', 'old');
    addSessionLog('other-test', 'info', 'keep');
    clearSessionLogs('logs-test');
    expect(getSessionLogs('logs-test')).toEqual([]);
    expect(getSessionLogs('other-test')[0].message).toBe('keep');
    addSessionLog('logs-test', 'warn', 'new');
    expect(getSessionLogs('logs-test').map(entry => entry.message)).toEqual(['new']);
  });
});

describe('sending log lines', () => {
  const everyone = vi.fn();
  const computers = vi.fn();
  /** What this window was sent, with each batch as its lines' text. */
  const sent = () => everyone.mock.calls.map(([channel, data]) => (
    channel === 'session-log-batch' ? [data.sessionId, data.entries.map((entry: { message: string }) => entry.message)] : [channel, data.sessionId]
  ));

  beforeEach(() => {
    setPaneRuntime({
      eventSink: { send: everyone }, daemonEventSink: { send: computers },
      getConfigManager: () => { throw new Error('not used'); }, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map(),
    });
  });
  afterEach(() => {
    resetPaneRuntimeForTests();
    everyone.mockReset();
    computers.mockReset();
  });

  it('sends this window one message per Pane for a burst, and connected computers each line', () => {
    for (const line of ['one', 'two', 'three']) addSessionLog('logs-test', 'info', line);
    addSessionLog('other-test', 'error', 'elsewhere');
    expect(everyone).not.toHaveBeenCalled();
    expect(computers.mock.calls.map(([channel, data]) => [channel, data.sessionId, data.entry.message])).toEqual([
      ['session-log', 'logs-test', 'one'], ['session-log', 'logs-test', 'two'], ['session-log', 'logs-test', 'three'],
      ['session-log', 'other-test', 'elsewhere'],
    ]);

    vi.advanceTimersByTime(50);
    expect(sent()).toEqual([['logs-test', ['one', 'two', 'three']], ['other-test', ['elsewhere']]]);
    addSessionLog('logs-test', 'info', 'later');
    vi.advanceTimersByTime(50);
    expect(sent().slice(2)).toEqual([['logs-test', ['later']]]);
  });

  it.each([['clearing', clearSessionLogs], ['closing', cleanupSessionLogs]])('never sends lines from before %s the Pane\'s logs', (_, end) => {
    addSessionLog('logs-test', 'info', 'before');
    addSessionLog('other-test', 'info', 'keep');
    end('logs-test');
    vi.advanceTimersByTime(1000);
    expect(sent()).toEqual([['session-logs-cleared', 'logs-test'], ['other-test', ['keep']]]);
  });

  it('sends lines printed after a clear, without the ones before it', () => {
    addSessionLog('logs-test', 'info', 'before');
    clearSessionLogs('logs-test');
    addSessionLog('logs-test', 'info', 'after');
    vi.advanceTimersByTime(50);
    expect(sent()).toEqual([['session-logs-cleared', 'logs-test'], ['logs-test', ['after']]]);
  });

  it('sends waiting lines before a view reads the history that has them, so it never shows them twice', () => {
    addSessionLog('logs-test', 'info', 'read');
    expect(getSessionLogs('logs-test').map(entry => entry.message)).toEqual(['read']);
    expect(sent()).toEqual([['logs-test', ['read']]]);
    vi.advanceTimersByTime(1000);
    expect(everyone).toHaveBeenCalledOnce();
  });

  it('tells the window to replace its lines when a burst drops some before they are sent', () => {
    addSessionLog('logs-test', 'info', 'prior', 'Script');
    vi.advanceTimersByTime(50);
    // With its source, the 16th chunk goes past 1 MiB: the prior line and chunk A are dropped.
    for (const letter of 'ABCDEFGHIJKLMNOP') addSessionLog('logs-test', 'info', letter.repeat(65536), 'Script');
    vi.advanceTimersByTime(50);
    addSessionLog('logs-test', 'info', 'next', 'Script');
    vi.advanceTimersByTime(50);

    const batches = everyone.mock.calls.map(([, data]) => [
      data.replace, data.entries.map((entry: { message: string }) => entry.message[0]).join(''),
    ]);
    expect(batches).toEqual([[undefined, 'p'], [true, 'BCDEFGHIJKLMNOP'], [undefined, 'n']]);
    expect(getSessionLogs('logs-test').map(entry => entry.message[0]).join('')).toBe('BCDEFGHIJKLMNOPn');
    expect(computers).toHaveBeenCalledTimes(18);
  });

  it('keeps sending after a window refused a message', () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    everyone.mockImplementationOnce(() => { throw new Error('window closed'); });
    addSessionLog('logs-test', 'info', 'lost');
    addSessionLog('other-test', 'info', 'sent');
    expect(() => vi.advanceTimersByTime(50)).not.toThrow();
    expect(sent().at(-1)).toEqual(['other-test', ['sent']]);
    expect(report).toHaveBeenCalledOnce();
    report.mockRestore();
  });
});
