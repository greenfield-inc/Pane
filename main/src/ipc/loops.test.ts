import { describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { StoredLoop } from '../services/loops/loopRepository';
import { agentFarmProfileOf } from '../services/sessionMove/rules';
import { prepareLoopSession, startLoopRun } from './loops';
import { PaneError } from '../../../shared/paneError';
import { isLoopAgent, loopInputSchema } from '../../../shared/types/loop';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';

// Slot times are worked for New York: 07:00 UTC on Oct 24 2026 is 03:00 EDT.
vi.stubEnv('TZ', 'America/New_York');

const slotAtMs = Date.parse('2026-10-24T07:00:00Z');

/** A run context in which Pane launched nothing it remembers. */
const noLaunches = { launchedCommand: () => undefined };

const nightly: StoredLoop = {
  id: 'loop-1',
  name: 'Nightly bug sweep',
  projectId: 1,
  cron: '0 3 * * *',
  agent: 'claude',
  initialInput: 'Sweep yesterday’s merged PRs for bugs.',
  enabled: true,
  scheduleFromMs: 0,
  createdAtMs: 0,
};

/** A registry whose `panes create` answers with `item` and records every call. */
function registryAnswering(item: Record<string, PaneCommandValue>) {
  const calls: Array<{ channel: string; request: PaneCommandValue }> = [];
  const registry = new PaneCommandRegistry();
  registry.register('runpane:panes:create', (request: PaneCommandValue) => {
    calls.push({ channel: 'runpane:panes:create', request });
    return { ok: item.ok, repo: { id: 1 }, items: [item] };
  });
  registry.register('runpane:panes:rename', (request: PaneCommandValue) => {
    calls.push({ channel: 'runpane:panes:rename', request });
    return { ok: true };
  });
  return { registry, calls };
}

describe('startLoopRun', () => {
  it('creates an agent run through panes create, waits for its prompt, and labels it by loop and slot', async () => {
    const { registry, calls } = registryAnswering({ ok: true, index: 0, name: 'x', pinned: false, sessionId: 'pane-7' });

    await expect(startLoopRun(registry, nightly, slotAtMs, noLaunches)).resolves.toEqual({ sessionId: 'pane-7' });
    expect(calls).toEqual([
      {
        channel: 'runpane:panes:create',
        request: {
          repo: { id: 1 },
          noFocus: true,
          waitReady: true,
          panes: [{
            name: 'nightly-bug-sweep · Oct 24 03:00',
            worktreeName: 'loop-nightly-bug-sweep-20261024-0300',
            pinned: false,
            tool: { agent: 'claude', initialInput: 'Sweep yesterday’s merged PRs for bugs.' },
          }],
        },
      },
      { channel: 'runpane:panes:rename', request: { paneId: 'pane-7', name: 'nightly-bug-sweep · Oct 24 03:00' } },
    ]);
  });

  it('runs a command loop with its branch template and no prompt to wait for', async () => {
    const { registry, calls } = registryAnswering({ ok: true, index: 0, name: 'x', pinned: false, sessionId: 'pane-8' });
    const command: StoredLoop = {
      ...nightly,
      agent: undefined,
      initialInput: undefined,
      toolCommand: 'agent-farm run dependency-check',
      worktreeTemplate: 'Deps Check',
    };

    await startLoopRun(registry, command, slotAtMs, noLaunches);
    expect(calls[0].request).toEqual({
      repo: { id: 1 },
      noFocus: true,
      waitReady: false,
      panes: [{
        name: 'nightly-bug-sweep · Oct 24 03:00',
        worktreeName: 'deps-check-20261024-0300',
        pinned: false,
        tool: { command: 'agent-farm run dependency-check' },
      }],
    });
  });

  it('returns a warning when the Pane started but its prompt was not confirmed', async () => {
    const { registry } = registryAnswering({
      ok: false,
      index: 0,
      name: 'x',
      pinned: false,
      sessionId: 'pane-9',
      readiness: { ok: true },
      initialInput: { delivered: true, submitted: false, inputBytes: 40, delivery: { state: 'in-composer', evidence: 'screen', message: 'The prompt is still in the composer.' } },
    });

    await expect(startLoopRun(registry, nightly, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: 'pane-9',
      warning: 'Pane could not confirm the prompt was submitted. The prompt is still in the composer.',
    });
  });

  it('returns a warning when the agent never became ready', async () => {
    const { registry } = registryAnswering({
      ok: false,
      index: 0,
      name: 'x',
      pinned: false,
      sessionId: 'pane-10',
      readiness: { ok: false, reason: { code: 'agent-not-ready', message: 'Claude did not show its prompt within 60s.' } },
      // Claude takes its prompt on the command line, so delivery has evidence but no message.
      initialInput: { delivered: false, submitted: false, inputBytes: 40, delivery: { state: 'unknown', evidence: 'argv' } },
    });

    await expect(startLoopRun(registry, nightly, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: 'pane-10',
      warning: 'When the run started, the agent did not become ready, so Pane could not confirm it got its prompt. Claude did not show its prompt within 60s.',
    });
  });

  it('says how to clear a folder-trust prompt the run is stuck at', async () => {
    const { registry } = registryAnswering({
      ok: false,
      index: 0,
      name: 'x',
      pinned: false,
      sessionId: 'pane-11',
      readiness: {
        ok: false,
        blocked: {
          kind: 'first-run-dialog',
          message: ' Accessing workspace:\n\n /repos/demo/worktrees/loop-ping-20261025-0118\n\n Quick safety check: Is this a project you created or one you trust?\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel',
          suggestedCommand: 'runpane panels input --panel p --keys down,enter --yes --json',
        },
      },
      initialInput: { delivered: false, submitted: false, inputBytes: 40, delivery: { state: 'unknown', evidence: 'argv' } },
    });

    await expect(startLoopRun(registry, nightly, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: 'pane-11',
      warning: 'When it started, the run was stopped at the agent\'s folder-trust prompt in its new worktree. '
        + 'If it is still there, open the run and answer it, or trust the project folder in the agent once so later runs start on their own.',
    });
  });

  it('fails the run when no Pane was created', async () => {
    const { registry } = registryAnswering({ ok: false, index: 0, error: { code: 'ERR_GIT', message: 'The default branch could not be fetched.' } });

    await expect(startLoopRun(registry, nightly, slotAtMs, noLaunches)).rejects.toThrow('The default branch could not be fetched.');
  });
});

const SESSION_ID = '__orchestration_session_1111__';
const panelIds = { claude: 'claude-panel', codex: 'codex-panel', cursor: 'cursor-panel', agy: 'agy-panel' };

/** A registry with stub Session and panel commands; records every call. */
function sessionRegistry(options: {
  session?: Record<string, PaneCommandValue>;
  resume?: Record<string, PaneCommandValue>;
  submit?: Record<string, PaneCommandValue>;
  /** The Session is gone: `sessions get` answers as the host does for an unknown id. */
  missing?: boolean;
  /** Names `sessions create` refuses because a Session (an archived one, say) has them. */
  takenNames?: string[];
  /** `panels resume` fails, as when Pane cannot run the agent at all. */
  resumeError?: string;
} = {}) {
  const calls: Array<{ channel: string; request: PaneCommandValue }> = [];
  const registry = new PaneCommandRegistry();
  const session = { id: SESSION_ID, name: 'Standups', agent: 'claude', launchCommand: '', panelIds, ...options.session };
  const answer = (channel: string, result: (request: PaneCommandValue) => PaneCommandValue) => registry.register(channel, (request: PaneCommandValue) => {
    calls.push({ channel, request });
    return result(request);
  });
  answer('runpane:sessions:get', () => {
    if (options.missing) throw new PaneError('ERR_SESSION_NOT_FOUND', `Session ${SESSION_ID} not found`, 'Pick a Session from `runpane sessions list --json`.');
    return { ok: true, session };
  });
  answer('runpane:sessions:create', request => {
    const { name } = decodeBoundary(request, boundary.object({ name: boundary.string }));
    if (options.takenNames?.includes(name)) throw new Error(`A Session named ${name} already exists`);
    return { ok: true, session: { ...session, id: '__orchestration_session_2222__', name } };
  });
  answer('runpane:sessions:update', () => ({ ok: true, session }));
  answer('runpane:panels:resume', () => {
    if (options.resumeError) throw new Error(options.resumeError);
    return { ok: true, readiness: { ok: true, state: { running: true, agentType: session.agent } }, ...options.resume };
  });
  answer('runpane:panels:submit', () => ({ ok: true, ...options.submit }));
  return { registry, calls };
}

describe('startLoopRun for a Session loop', () => {
  const standup: StoredLoop = { ...nightly, projectId: undefined, orchestrationSessionId: SESSION_ID, initialInput: 'Post the standup.' };

  it('starts the Session agent tab and sends the prompt there, with no new Pane', async () => {
    const { registry, calls } = sessionRegistry();
    await expect(startLoopRun(registry, standup, slotAtMs, noLaunches)).resolves.toEqual({ sessionId: null });
    expect(calls).toEqual([
      { channel: 'runpane:sessions:get', request: { sessionId: SESSION_ID } },
      { channel: 'runpane:panels:resume', request: { panelId: 'claude-panel', waitReady: true } },
      { channel: 'runpane:panels:submit', request: { panelId: 'claude-panel', input: 'Post the standup.', source: 'agent', expectReport: false } },
    ]);
  });

  it('does not type the prompt into a prompt the agent is stopped at', async () => {
    const { registry, calls } = sessionRegistry({ resume: { readiness: { ok: false, blocked: { message: 'Do you want to proceed? 1. Yes 2. No' }, state: { running: true, agentType: 'claude' } } } });
    await expect(startLoopRun(registry, standup, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: null,
      warning: 'When this run started, the Session\'s agent was stopped at a prompt. The loop\'s prompt was not sent. Open the Session and answer it.',
    });
    expect(calls.map(call => call.channel)).not.toContain('runpane:panels:submit');
  });

  it('never types the prompt into a shell whose agent launch exited or never showed an agent', async () => {
    // The reviewer's repro: the custom command exits back to a live shell, and resume reports command-exited.
    const exited = sessionRegistry({ resume: { readiness: {
      ok: false,
      reason: { code: 'command-exited', message: 'The Claude Code command exited back to the shell, so the panel will not become ready. It printed: "error: unknown option \'--bogus-flag\'". Nothing was sent to it.' },
      state: { running: true },
    } } });
    await expect(startLoopRun(exited.registry, standup, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: null,
      warning: 'When this run started, the Session\'s agent was not running: its launch command exited back to the shell, printing "error: unknown option \'--bogus-flag\'". '
        + 'The loop\'s prompt was not sent. Open the Session, fix the agent\'s launch command, and start the agent again in its tab; the next run sends the prompt.',
    });
    expect(exited.calls.map(call => call.channel)).not.toContain('runpane:panels:submit');

    const noAgent = sessionRegistry({ resume: { readiness: { ok: false, reason: { code: 'no-agent-detected', message: 'No agent.' }, state: { running: true } } } });
    await startLoopRun(noAgent.registry, standup, slotAtMs, noLaunches);
    const stopped = sessionRegistry({ resume: { readiness: { ok: false, state: { running: false } } } });
    await startLoopRun(stopped.registry, standup, slotAtMs, noLaunches);
    // Windows QA: the launch failed and left a bare shell that Pane cannot tell has exited, so the declared agent is never ready and is not working.
    const bareShell = sessionRegistry({ resume: { readiness: {
      ok: false,
      reason: { code: 'agent-not-ready', message: 'Pane detected Claude Code, but its input box was not ready within 60 s.' },
      state: { running: true, agentType: 'claude', activityStatus: 'idle' },
    } } });
    await expect(startLoopRun(bareShell.registry, standup, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: null,
      warning: 'When this run started, no ready agent was found in the Session\'s tab; its launch may have failed and left a plain shell. '
        + 'The loop\'s prompt was not sent. Open the Session and start the agent again in its tab; the next run sends the prompt.',
    });
    expect([...noAgent.calls, ...stopped.calls, ...bareShell.calls].map(call => call.channel)).not.toContain('runpane:panels:submit');
  });

  it('queues the prompt for an agent that is busy on a turn', async () => {
    const { registry, calls } = sessionRegistry({ resume: { readiness: {
      ok: false,
      reason: { code: 'agent-not-ready', message: 'Pane detected Claude Code, but its input box was not ready within 60 s.' },
      state: { running: true, agentType: 'claude', activityStatus: 'active' },
    } } });
    await expect(startLoopRun(registry, standup, slotAtMs, noLaunches)).resolves.toEqual({ sessionId: null });
    expect(calls.map(call => call.channel)).toContain('runpane:panels:submit');
  });

  it('holds runs while the agent still runs from a launch without the unattended flags', async () => {
    const stale = sessionRegistry();
    await expect(startLoopRun(stale.registry, standup, slotAtMs, { launchedCommand: () => 'claude --append-system-prompt "Never use --dangerously-skip-permissions"' })).resolves.toEqual({
      sessionId: null,
      warning: 'When this run started, the Session\'s agent was still running from before it was set to skip permission prompts. The loop\'s prompt was not sent. '
        + 'Exit the agent in the Session\'s tab and start it again (it resumes the same conversation); the next run sends the prompt.',
    });
    expect(stale.calls.map(call => call.channel)).not.toContain('runpane:panels:submit');

    const restarted = sessionRegistry();
    await expect(startLoopRun(restarted.registry, standup, slotAtMs, { launchedCommand: () => 'claude --dangerously-skip-permissions --resume 5f0c' })).resolves.toEqual({ sessionId: null });

    const agentFarm = sessionRegistry();
    await expect(startLoopRun(agentFarm.registry, standup, slotAtMs, { launchedCommand: () => 'agent-farm run --native-arg=--dangerously-skip-permissions greenfield/seo' })).resolves.toEqual({ sessionId: null });
  });

  it('warns when the prompt was not confirmed', async () => {
    const unconfirmed = sessionRegistry({ submit: { ok: false, blocked: { message: 'The agent is waiting for input.' } } });
    await expect(startLoopRun(unconfirmed.registry, standup, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: null,
      // App words only: no CLI commands from the submit result.
      warning: 'When this run started, Pane could not confirm the Session\'s agent got the prompt. Open the Session to check whether it arrived.',
    });
  });

  it('restores an archived Session, unpinned, and sends the run there', async () => {
    const { registry, calls } = sessionRegistry({ session: { archived: true, isPinned: true } });
    await expect(startLoopRun(registry, standup, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: null,
      recovered: { kind: 'restored', sessionId: SESSION_ID, sessionName: 'Standups' },
    });
    expect(calls.map(call => call.channel)).toEqual(['runpane:sessions:get', 'runpane:sessions:update', 'runpane:panels:resume', 'runpane:panels:submit']);
    expect(calls[1].request).toEqual({ selector: { sessionId: SESSION_ID }, input: { archived: false, isPinned: false, source: 'user' } });
  });

  it('says the Session was restored when the run then fails to reach its agent', async () => {
    const { registry } = sessionRegistry({ session: { archived: true }, resumeError: 'Pane could not run Claude Code to read its version.' });
    await expect(startLoopRun(registry, standup, slotAtMs, noLaunches)).rejects.toThrow(
      'Pane restored the archived Session Standups for this run, but the prompt was not sent: Pane could not run Claude Code to read its version.',
    );
  });

  it('recreates a missing Session from the loop\'s name and agent, numbered when an archived one keeps the name', async () => {
    const { registry, calls } = sessionRegistry({ missing: true, takenNames: ['Nightly bug sweep'] });
    await expect(startLoopRun(registry, standup, slotAtMs, noLaunches)).resolves.toEqual({
      sessionId: null,
      recovered: { kind: 'recreated', sessionId: '__orchestration_session_2222__', sessionName: 'Nightly bug sweep 2' },
    });
    expect(calls.filter(call => call.channel === 'runpane:sessions:create').map(call => call.request)).toEqual([
      { name: 'Nightly bug sweep', agent: 'claude', launchCommand: '' },
      { name: 'Nightly bug sweep 2', agent: 'claude', launchCommand: '' },
    ]);
    expect(calls.at(-1)).toEqual({ channel: 'runpane:panels:submit', request: { panelId: 'claude-panel', input: 'Post the standup.', source: 'agent', expectReport: false } });
  });

  it('starts an Antigravity Session tab and sends the prompt to its panel', async () => {
    expect(isLoopAgent('agy')).toBe(true);
    const decoded = decodeBoundary({
      name: 'Antigravity check',
      orchestrationSessionId: SESSION_ID,
      cron: '0 * * * *',
      agent: 'agy',
      initialInput: 'Check open PRs.',
      enabled: true,
    }, loopInputSchema);
    const agyLoop: StoredLoop = { ...standup, agent: decoded.agent, initialInput: decoded.initialInput };
    const { registry, calls } = sessionRegistry({ session: { agent: 'agy' } });
    await expect(startLoopRun(registry, agyLoop, slotAtMs, noLaunches)).resolves.toEqual({ sessionId: null });
    expect(calls).toEqual([
      { channel: 'runpane:sessions:get', request: { sessionId: SESSION_ID } },
      { channel: 'runpane:panels:resume', request: { panelId: 'agy-panel', waitReady: true } },
      { channel: 'runpane:panels:submit', request: { panelId: 'agy-panel', input: 'Check open PRs.', source: 'agent', expectReport: false } },
    ]);
  });
});

describe('prepareLoopSession', () => {
  it('creates a new Session named after the loop, already unattended by its default command', async () => {
    const { registry, calls } = sessionRegistry();
    await expect(prepareLoopSession(registry, 'new', { name: 'Morning standup', agent: 'claude' })).resolves.toBe('__orchestration_session_2222__');
    expect(calls).toEqual([{ channel: 'runpane:sessions:create', request: { name: 'Morning standup', agent: 'claude', launchCommand: '' } }]);
  });

  it('unpins the Session it targets: a loop\'s Session lives under Loops', async () => {
    const { registry, calls } = sessionRegistry({ session: { isPinned: true } });
    await prepareLoopSession(registry, SESSION_ID, { name: 'Standup', agent: 'claude' });
    expect(calls[1]).toEqual({ channel: 'runpane:sessions:update', request: { selector: { sessionId: SESSION_ID }, input: { isPinned: false, source: 'user' } } });
  });

  it('finds a Session by name and adds the missing unattended flag to its custom command', async () => {
    const { registry, calls } = sessionRegistry({ session: { agent: 'codex', launchCommand: 'codex --model gpt-5' } });
    await expect(prepareLoopSession(registry, 'Standups', { name: 'Standup', agent: 'codex' })).resolves.toBe(SESSION_ID);
    expect(calls).toEqual([
      { channel: 'runpane:sessions:get', request: { name: 'Standups' } },
      { channel: 'runpane:sessions:update', request: { selector: { sessionId: SESSION_ID }, input: { launchCommand: 'codex --yolo --model gpt-5', source: 'user' } } },
    ]);
  });

  it('adds the flag to the agent itself, not because a quoted argument mentions it', async () => {
    const { registry, calls } = sessionRegistry({ session: { launchCommand: 'claude --append-system-prompt "Never use --dangerously-skip-permissions on production"' } });
    await prepareLoopSession(registry, SESSION_ID, { name: 'Standup', agent: 'claude' });
    expect(calls[1]).toEqual({ channel: 'runpane:sessions:update', request: { selector: { sessionId: SESSION_ID }, input: {
      launchCommand: 'claude --dangerously-skip-permissions --append-system-prompt "Never use --dangerously-skip-permissions on production"', source: 'user',
    } } });
  });

  it('passes the missing flag through an Agent Farm launch as a native argument after its profile, where Session Move reads it', async () => {
    const { registry, calls } = sessionRegistry({ session: { launchCommand: 'agent-farm run greenfield/seo-orchestrator:claude --directory ~/repos/site' } });
    await prepareLoopSession(registry, SESSION_ID, { name: 'SEO', agent: 'claude' });
    const launchCommand = 'agent-farm run greenfield/seo-orchestrator:claude --native-arg=--dangerously-skip-permissions --directory ~/repos/site';
    expect(calls[1]).toEqual({ channel: 'runpane:sessions:update', request: { selector: { sessionId: SESSION_ID }, input: { launchCommand, source: 'user' } } });
    expect(agentFarmProfileOf(launchCommand)).toBe('greenfield/seo-orchestrator');
  });

  it('counts a native-arg spelling as the flag only among Agent Farm\'s own options', async () => {
    for (const [launchCommand, expected] of [
      ['codex -- --native-arg=--yolo', 'codex --yolo -- --native-arg=--yolo'],
      ['agent-farm run greenfield/implementer:codex -- --native-arg=--yolo', 'agent-farm run greenfield/implementer:codex --native-arg=--yolo -- --native-arg=--yolo'],
    ]) {
      const { registry, calls } = sessionRegistry({ session: { agent: 'codex', launchCommand } });
      await prepareLoopSession(registry, SESSION_ID, { name: 'Standup', agent: 'codex' });
      expect(calls[1]).toEqual({ channel: 'runpane:sessions:update', request: { selector: { sessionId: SESSION_ID }, input: { launchCommand: expected, source: 'user' } } });
    }
  });

  it('refuses an Agent Farm Session whose agent already runs in a chat tab, and changes nothing', async () => {
    const { registry, calls } = sessionRegistry({ session: { isPinned: true, launchCommand: 'agent-farm run greenfield/seo-orchestrator' } });
    await expect(prepareLoopSession(registry, SESSION_ID, { name: 'SEO', agent: 'claude' }, { isChatTab: () => true })).rejects.toMatchObject({
      code: 'ERR_LOOP_INVALID',
      message: 'Session Standups runs its Agent Farm agent in a chat tab, which loops cannot send prompts to yet. Nothing was saved.',
    });
    expect(calls.map(call => call.channel)).toEqual(['runpane:sessions:get']);
  });

  it('leaves an Agent Farm launch that already passes the flag, in either form, alone', async () => {
    for (const launchCommand of ['agent-farm run greenfield/implementer:codex --native-arg=--yolo', 'agent-farm run greenfield/implementer:codex -- --yolo']) {
      const { registry, calls } = sessionRegistry({ session: { agent: 'codex', launchCommand } });
      await prepareLoopSession(registry, SESSION_ID, { name: 'Standup', agent: 'codex' });
      expect(calls.map(call => call.channel)).toEqual(['runpane:sessions:get']);
    }
  });

  it('refuses a wrapped or compound launch command it cannot change safely, and changes nothing', async () => {
    for (const launchCommand of [
      "sh -c 'codex --model gpt-5'", 'codex --model gpt-5 && say done', 'OPENAI_API_KEY=x codex', 'npx codex',
      'npx agent-farm run greenfield/implementer:codex', 'agent-farm run greenfield/implementer:codex; say done', 'agent-farm ui',
    ]) {
      const { registry, calls } = sessionRegistry({ session: { agent: 'codex', launchCommand } });
      await expect(prepareLoopSession(registry, SESSION_ID, { name: 'Standup', agent: 'codex' })).rejects.toMatchObject({
        code: 'ERR_LOOP_INVALID',
        message: `Session Standups launches its agent with \`${launchCommand}\`, which Pane cannot safely change to skip permission prompts. Nothing was saved.`,
      });
      expect(calls.map(call => call.channel)).toEqual(['runpane:sessions:get']);
    }
  });

  it.each([
    ['opencode', 'opencode --auto', 'OpenCode'],
    ['pi', 'pi', 'Pi'],
  ])('refuses a %s Session instead of switching it to the loop\'s agent', async (agent, launchCommand, label) => {
    const { registry, calls } = sessionRegistry({ session: { agent, launchCommand } });
    await expect(prepareLoopSession(registry, SESSION_ID, { name: 'Standup', agent: 'claude' })).rejects.toMatchObject({
      code: 'ERR_LOOP_INVALID',
      message: `Session Standups runs ${label}, which loops cannot run yet. Nothing was saved.`,
    });
    expect(calls.map(call => call.channel)).toEqual(['runpane:sessions:get']);
  });

  it('leaves a command that already skips prompts alone, and switches a Session to the loop\'s agent', async () => {
    const unattended = sessionRegistry({ session: { agent: 'cursor', launchCommand: 'cursor-agent --trust --force' } });
    await prepareLoopSession(unattended.registry, SESSION_ID, { name: 'Standup', agent: 'cursor' });
    expect(unattended.calls.map(call => call.channel)).toEqual(['runpane:sessions:get']);

    const other = sessionRegistry({ session: { agent: 'codex', launchCommand: 'codex' } });
    await prepareLoopSession(other.registry, SESSION_ID, { name: 'Standup', agent: 'claude' });
    expect(other.calls[1]).toEqual({ channel: 'runpane:sessions:update', request: { selector: { sessionId: SESSION_ID }, input: { agent: 'claude', source: 'user' } } });
  });

  it('prepares Antigravity Sessions with --dangerously-skip-permissions for direct and Agent Farm commands', async () => {
    const decoded = decodeBoundary({
      name: 'Antigravity check',
      orchestrationSessionId: SESSION_ID,
      cron: '0 * * * *',
      agent: 'agy',
      initialInput: 'Check open PRs.',
      enabled: true,
    }, loopInputSchema);
    if (!decoded.agent) throw new Error('expected decoded agent');

    const direct = sessionRegistry({ session: { agent: 'agy', launchCommand: 'agy --model gemini-2.5-pro' } });
    await expect(prepareLoopSession(direct.registry, SESSION_ID, { name: 'Check', agent: decoded.agent })).resolves.toBe(SESSION_ID);
    expect(direct.calls[1]).toEqual({
      channel: 'runpane:sessions:update',
      request: { selector: { sessionId: SESSION_ID }, input: { launchCommand: 'agy --dangerously-skip-permissions --model gemini-2.5-pro', source: 'user' } },
    });

    const agentFarm = sessionRegistry({ session: { agent: 'agy', launchCommand: 'agent-farm run greenfield/sweep:agy --directory ~/repos/site' } });
    await expect(prepareLoopSession(agentFarm.registry, SESSION_ID, { name: 'Check', agent: decoded.agent })).resolves.toBe(SESSION_ID);
    expect(agentFarm.calls[1]).toEqual({
      channel: 'runpane:sessions:update',
      request: { selector: { sessionId: SESSION_ID }, input: { launchCommand: 'agent-farm run greenfield/sweep:agy --native-arg=--dangerously-skip-permissions --directory ~/repos/site', source: 'user' } },
    });
  });
});
