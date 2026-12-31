import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import type { RunpaneWorkspaceEntry } from '../../../shared/types/runpaneOrchestration';
import type { TerminalAgentReport } from '../../../shared/types/panels';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { detectAgentComposer, usageLimitNotice } from './agents/agentScreenSignature';
import { detectAgentState } from './agentStatus/manifestEngine';
import { getManifestForAgent } from './agentStatus/manifests';
import { chatWorkerStatus, moveWorker, nameWorkers, terminalWorkerStatus, type ChatWorkerEvidence, type TerminalWorkerEvidence } from './sessionWorkers';
import { TerminalStateEmulator } from './terminalStateEmulator';

const at = (minute: number) => `2026-12-21T10:${String(minute).padStart(2, '0')}:00.000Z`;

describe('worker names', () => {
  const pane = (name: string, ...tabs: string[]) => ({ name, tabs: tabs.map(panelId => ({ panelId, title: panelId.split(':')[1] })) });

  it('names a first tab after its Pane, another after both, and numbers a clash across the Session', () => {
    expect(nameWorkers({}, [pane('Fix the Login!', 'a:Claude', 'a:Code review'), pane('fix-the-login', 'b:Codex'), pane('修复', 'c:Claude')])).toEqual({
      'a:Claude': 'fix-the-login', 'a:Code review': 'fix-the-login-code-review', 'b:Codex': 'fix-the-login-2', 'c:Claude': 'worker',
    });
  });

  it('leaves a launch command out of a name, but for its profile', () => {
    const titled = (...titles: string[]) => [{ name: 'Checkout', tabs: titles.map((title, index) => ({ panelId: `${index}`, title })) }];
    expect(Object.values(nameWorkers({}, titled('Claude', 'agent-farm run shop/reviewer:codex', '/opt/tools/bin/agent-farm…', '~/bin/agent --fast', 'QA / phone'))))
      .toEqual(['checkout', 'checkout-reviewer', 'checkout-2', 'checkout-3', 'checkout-qa-phone']);
  });

  it('keeps a name when the Pane is renamed, and never gives a closed tab\'s name to another worker', () => {
    const before = nameWorkers({}, [pane('Login', 'a:Claude')]);
    expect(nameWorkers(before, [pane('Something else', 'a:Claude')])).toBe(before);
    expect(nameWorkers(before, [pane('Login', 'a:Codex')])).toEqual({ 'a:Claude': 'login', 'a:Codex': 'login-2' });
  });

  it('moves a name to the tab that takes over, in the Pane or in another one', () => {
    expect(nameWorkers(moveWorker({ 'a:Claude': 'login' }, 'a:Claude', 'a:Next'), [pane('Login', 'a:Claude', 'a:Next')])).toEqual({ 'a:Next': 'login', 'a:Claude': 'login-claude' });
    const handed = { name: 'Login on the laptop', tabs: [{ panelId: 'b:Codex', title: 'Codex', replacesPanelId: 'a:Claude' }] };
    const names = nameWorkers({ 'a:Claude': 'login' }, [pane('Login', 'a:Claude'), handed]);
    expect(names).toEqual({ 'b:Codex': 'login', 'a:Claude': 'login-2' });
    expect(nameWorkers(names, [pane('Login', 'a:Claude'), handed])).toBe(names);
  });
});

type Agent = 'claude' | 'codex';
type Terminal = NonNullable<TerminalWorkerEvidence['terminal']>;

/** What the terminal manager reports for a screen, from the same rules it uses. */
function terminalShowing(agent: Agent, screen: string, overrides: Partial<Terminal> = {}): Terminal {
  const detection = detectAgentState(getManifestForAgent(agent), { screen, oscTitle: '', oscProgress: '' });
  return {
    agentType: agent, status: detection.state, detection, screenText: screen, rests: false,
    inputBox: detection.visibleIdle || detectAgentComposer(screen, agent).isPresent,
    exited: false, programRuns: true, launching: false, ...overrides,
  };
}

const status = (terminal: Terminal | undefined, rest: Partial<TerminalWorkerEvidence> = {}) =>
  terminalWorkerStatus('tab', { terminal, paused: false, journal: [], ...rest });

const recordingSchema = boundary.object({
  agent: boundary.enumeration('claude', 'codex'), cols: boundary.number, rows: boundary.number,
  frames: boundary.array(boundary.object({ t: boundary.number, data: boundary.string })),
  marks: boundary.array(boundary.object({ t: boundary.number, label: boundary.string })),
});

/** A recorded agent's screen `after` ms past a mark. */
async function recorded(name: string, mark: string, after: number): Promise<Terminal> {
  const recording = decodeBoundary(JSON.parse(readFileSync(path.join(__dirname, 'agentStatus', '__fixtures__', 'screens', `${name}.json`), 'utf8')), recordingSchema);
  const until = recording.marks.find(entry => entry.label === mark);
  if (!until) throw new Error(`no mark ${mark}`);
  const emulator = new TerminalStateEmulator(recording.cols, recording.rows);
  for (const frame of recording.frames) if (frame.t <= until.t + after) emulator.write(frame.data);
  await emulator.waitForIdle();
  const screen = emulator.getScreenText();
  const detection = detectAgentState(getManifestForAgent(recording.agent), { screen, oscTitle: emulator.getOscTitle(), oscProgress: emulator.getOscProgress() });
  emulator.dispose();
  return { ...terminalShowing(recording.agent, screen), detection, status: detection.state };
}

const RULE = '─'.repeat(60);
const claudeScreen = (...above: string[]) => [...above, '', RULE, '❯ ', RULE, '  ? for shortcuts'].join('\n');
const codexScreen = (...above: string[]) => [...above, '', '› Ask Codex to do anything', '', '  gpt-6 high · ~/shop'].join('\n');

const CLAUDE_NOTICE = '  ⎿  You\'ve hit your weekly limit · resets Dec 22 at 9pm (Europe/Berlin)';
const CLAUDE_MENU = [
  '❯ add the search page', '', CLAUDE_NOTICE, '▔'.repeat(60), '  What do you want to do?', '',
  '  ❯ 1. Stop and wait for limit to reset', '    2. Wait here, then continue automatically at Dec 22 at 9pm', '    3. Switch to usage credits', '',
  '  Enter to confirm · Esc to cancel',
].join('\n');
const CODEX_NOTICE = ['■ You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to', 'purchase more credits or try again at Dec 22nd, 2026 3:39 PM.'];

describe('a terminal worker\'s state from recorded screens', () => {
  it.each([
    ['claude-long-bash', 'turn-start', 20_000, 'busy'],
    ['claude-long-bash', 'turn-end', 3_000, 'idle'],
    ['claude-permission', 'permission', 3_000, 'waiting'],
    ['codex-approval-typing', 'approval', 3_000, 'waiting'],
    ['codex-long-command', 'turn-start', 20_000, 'busy'],
    ['codex-long-command', 'turn-end', 3_000, 'idle'],
  ])('%s, %s: %s ms on is %s', async (name, mark, after, state) => {
    expect(status(await recorded(name, mark, after)).state).toBe(state);
  });
});

describe('a worker at its usage limit', () => {
  it.each<[string, Agent, string]>([
    ['Claude\'s menu', 'claude', CLAUDE_MENU],
    ['Claude after the menu is closed', 'claude', claudeScreen('❯ add the search page', '', CLAUDE_NOTICE, '     /usage-credits to finish what you\'re working on.', '⏺ Automatic continue stopped · send a prompt to continue')],
    ['Claude, stopped after a command', 'claude', claudeScreen('⏺ Bash(pnpm test)', '  ⎿  12 passed', CLAUDE_NOTICE)],
    ['Claude, stopped after a line of its own', 'claude', claudeScreen('⏺ Now the search page.', CLAUDE_NOTICE)],
    ['Claude with a hint on its input box', 'claude', claudeScreen(CLAUDE_NOTICE).replace(`\n${RULE}`, `\n  new task? /clear to save 278k toke… · ✔ Update installed\n${RULE}`)],
    ['Claude out of credits', 'claude', claudeScreen('  ⎿  You\'re out of usage credits · /usage-credits to buy more')],
    ['Claude at its organization\'s limit', 'claude', claudeScreen('  ⎿  You\'ve hit your org\'s monthly spend limit · visit claude.ai to raise it')],
    ['Codex out of credits', 'codex', codexScreen('■ Your workspace is out of credits. Add credits to continue.')],
    ['Codex at its spend cap', 'codex', codexScreen('■ You hit your spend cap set in your workspace. Increase your spend cap to continue.')],
    ['Codex\'s notice', 'codex', codexScreen('› add the search page', '', ...CODEX_NOTICE)],
    ['Codex\'s switch-model menu', 'codex', [...CODEX_NOTICE, '', '  Approaching rate limits', '  Switch to gpt-6-luna for lower credit usage?', '', '› 1. Switch to gpt-6-luna', '  2. Keep current model', '  enter select · esc back'].join('\n')],
  ])('%s is a usage limit, with the vendor\'s words', (_name, agent, screen) => {
    expect(status(terminalShowing(agent, screen))).toMatchObject({ state: 'usage-limit', detail: expect.stringMatching(/^You/u) });
  });

  it('gives a wrapped notice whole, so its reset time is in the event', () => {
    expect(usageLimitNotice(codexScreen('› add the search page', '', ...CODEX_NOTICE), 'codex')).toBe(CODEX_NOTICE.join(' ').slice(2));
    expect(usageLimitNotice(CLAUDE_MENU, 'claude')).toBe('You\'ve hit your weekly limit · resets Dec 22 at 9pm (Europe/Berlin)');
  });

  it('is a limit while Claude has a command running in the background, which reads as working', () => {
    const terminal = terminalShowing('claude', claudeScreen(CLAUDE_NOTICE));
    const working = { ...terminal, status: 'working' as const, detection: { ...terminal.detection!, visibleIdle: false, visibleWorking: true }, rests: true };
    expect(status(working).state).toBe('usage-limit');
  });

  it.each<[string, Agent, string]>([
    ['Claude says it in a reply', 'claude', claudeScreen('⏺ The banner reads "You\'ve hit your weekly limit · resets 9pm".', '  You\'ve hit your weekly limit · resets 9pm')],
    ['Claude repeats it, mark and all, and goes on', 'claude', claudeScreen('⏺ The banner says:', CLAUDE_NOTICE, '  It resets at 9pm.')],
    ['Claude printed it from a file', 'claude', claudeScreen('⏺ Bash(cat limits.txt)', '  ⎿  You\'ve hit your weekly limit · resets 9pm', '', '⏺ That file holds the notice.')],
    ['Claude stopped after printing it', 'claude', claudeScreen('⏺ Bash(cat limits.txt &&', '      echo)', '  ⎿  You\'ve hit your weekly limit · resets 9pm')],
    ['Claude printed the menu from a file', 'claude', claudeScreen('⏺ Bash(cat menu.txt)', '  ⎿  What do you want to do?', '     ❯ 1. Stop and wait for limit to reset', '     Enter to confirm · Esc to cancel', '', '⏺ That is the menu.')],
    ['Claude says it is out of credits', 'claude', claudeScreen('⏺ The page says:', '  You\'re out of usage credits.')],
    ['the person types it', 'claude', ['⏺ Done.', '', RULE, '❯ You\'ve hit your weekly limit', RULE, '  ? for shortcuts'].join('\n')],
    ['Claude went on after the limit', 'claude', claudeScreen(CLAUDE_NOTICE, '', '❯ go on', '', '⏺ The search page is in.')],
    ['Codex says it in a reply', 'codex', codexScreen('• The notice is "■ You’ve hit your usage limit."', '  You’ve hit your usage limit.')],
    ['Codex went on after the limit', 'codex', codexScreen(...CODEX_NOTICE, '', '› go on', '', '• The search page is in.')],
  ])('%s: not a limit', (_name, agent, screen) => {
    expect(usageLimitNotice(screen, agent)).toBeUndefined();
    expect(status(terminalShowing(agent, screen)).state).toBe('idle');
  });
});

describe('a terminal worker\'s other states', () => {
  const idle = terminalShowing('claude', claudeScreen('⏺ Done.'));
  const report = (state: TerminalAgentReport['state'], minute: number): TerminalAgentReport => ({ state, summary: 'search page', reportedAt: at(minute) });
  let gen = 0;
  const entry = (minute: number, kind: RunpaneWorkspaceEntry['kind'], extra: Partial<RunpaneWorkspaceEntry> = {}): RunpaneWorkspaceEntry =>
    ({ gen: ++gen, at: at(minute), kind, paneId: 'pane', paneName: 'Search', panelId: 'tab', source: 'agent', ...extra });
  const busy = (minute: number) => entry(minute, 'agent.busy', { from: 'idle', to: 'working' });
  const ready = (minute: number, worked = true) => entry(minute, 'agent.ready', { from: 'working', to: 'idle', worked: worked || undefined });

  it('waits on a prompt, and says since when', () => {
    expect(status({ ...idle, status: 'blocked' }, { journal: [busy(1), entry(2, 'agent.blocked')] })).toEqual({ state: 'waiting', since: at(2) });
  });

  it('starts until the agent is up, but a prompt or an ended launch shows through', () => {
    const launching = { ...idle, launching: true };
    expect(status(launching).state).toBe('starting');
    expect(status({ ...launching, status: 'blocked' }).state).toBe('waiting');
    expect(status({ ...launching, exited: true }).state).toBe('exited');
  });

  it('exited: back at a shell, not running, or paused', () => {
    expect(status({ ...idle, exited: true })).toMatchObject({ state: 'exited', detail: expect.stringContaining('shell') });
    expect(status(undefined, { journal: [ready(1), entry(3, 'panel.exited')] })).toEqual({ state: 'exited', since: at(3), detail: 'the agent quit' });
    expect(status(undefined, { absent: 'restarted' })).toMatchObject({ state: 'exited', detail: expect.stringContaining('Pane restarted') });
    expect(status(undefined, { absent: 'starting' })).toEqual({ state: 'starting' });
    expect(status(undefined, { paused: true }).detail).toBe('paused');
  });

  it('is idle, not busy, when only its output or a command it left running still reads as working', () => {
    expect(status({ ...idle, status: 'working' }).state).toBe('idle');
    const background = { ...idle.detection!, visibleIdle: false };
    expect(status({ ...idle, status: 'working', detection: background, rests: true }).state).toBe('idle');
  });

  it('is unknown where Pane sees neither the program nor its input box', () => {
    const blank = terminalShowing('claude', 'some text', { status: 'idle', programRuns: false });
    expect(status(blank)).toEqual({ state: 'unknown' });
  });

  it('is done after a done report, then busy and idle again once it is given more to do', () => {
    const done = report('done', 5);
    const first = [busy(1), ready(6)];
    // Sent more before Pane saw that turn end, or before a restart emptied the journal.
    expect(status(idle, { report: done, askedAt: at(6), journal: [busy(1), ready(9)] }).state).toBe('idle');
    expect(status(undefined, { report: done, askedAt: at(6) }).state).toBe('exited');
    expect(status(idle, { report: done, askedAt: at(4) }).state).toBe('done');
    expect(status(idle, { report: done, journal: first })).toEqual({ state: 'done', since: at(6) });
    // Typing in the tab, and the restart of Pane, are not a new turn.
    expect(status(idle, { report: done, journal: [...first, busy(7), ready(8, false), entry(9, 'agent.busy', { to: 'working' }), ready(10)] }).state).toBe('done');
    const working = { ...idle, status: 'working' as const, detection: { ...idle.detection!, visibleIdle: false, visibleWorking: true } };
    expect(status(working, { report: done, journal: [...first, busy(7)] })).toEqual({ state: 'busy', since: at(7) });
    expect(status(idle, { report: done, journal: [...first, busy(7), ready(8)] })).toEqual({ state: 'idle', since: at(8) });
  });

  it('is not done while it waits, is out of usage or reported something else', () => {
    expect(status({ ...idle, status: 'blocked' }, { report: report('done', 5) }).state).toBe('waiting');
    expect(status(idle, { report: report('blocked', 5) }).state).toBe('idle');
  });
});

describe('a chat worker\'s state', () => {
  const turn = (from: number, to: number) => ({ after: 'm', stopReason: 'end_turn', startedAt: at(from), endedAt: at(to) });
  const chat = (evidence: Partial<ChatWorkerEvidence>) => chatWorkerStatus({ status: 'idle', running: true, paused: false, turns: [turn(1, 2)], ...evidence });

  it.each<[Partial<ChatWorkerEvidence>, object]>([
    [{ status: 'starting' }, { state: 'starting' }],
    [{ status: 'working', turnStartedAt: at(4) }, { state: 'busy', since: at(4) }],
    [{ status: 'blocked' }, { state: 'waiting' }],
    [{}, { state: 'idle', since: at(2) }],
    [{ running: false, paused: true }, { state: 'exited', detail: 'paused' }],
    [{ status: 'stopped', running: false, problem: 'The agent stopped.' }, { state: 'exited', detail: 'The agent stopped.' }],
    [{ lastText: 'You\'ve hit your weekly limit · resets 9pm' }, { state: 'usage-limit', detail: 'You\'ve hit your weekly limit · resets 9pm', since: at(2) }],
    [{ lastText: 'The agent reported an error: You’ve hit your usage limit. Try again at 3 PM..' }, { state: 'usage-limit' }],
    [{ lastText: 'The notice says "You\'ve hit your weekly limit".' }, { state: 'idle' }],
  ])('%o', (evidence, expected) => {
    expect(chat(evidence)).toMatchObject(expected);
  });

  it('is done until a turn begins after the report', () => {
    const report: TerminalAgentReport = { state: 'done', summary: 'search page', reportedAt: at(3) };
    expect(chat({ report, turns: [turn(1, 4)] })).toEqual({ state: 'done', since: at(4) });
    expect(chat({ report, status: 'working', turnStartedAt: at(5) }).state).toBe('busy');
    expect(chat({ report, turns: [turn(1, 4), turn(5, 6)] })).toEqual({ state: 'idle', since: at(6) });
  });
});
