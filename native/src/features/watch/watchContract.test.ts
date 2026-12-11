import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import type { MachineFeed, MachineSnapshot } from '@/features/allMachines/allMachinesList';
import { buildWidgetSnapshot, oneTapAnswers, quickAnswers } from '@/features/widgets/buildSnapshot';
import { versionedValue, WIDGET_SNAPSHOT_VERSION, type WidgetSnapshot } from '@/features/widgets/widgetSnapshot';

import { commandForWatchAnswer, openTargetForWatch, WATCH_OPEN } from './watchAnswers';

// The watch targets and the phone's side of the link have no test target, and a field that drifts
// leaves every watch on "Open Pane on iPhone" with nothing failing. So the Swift files are read as
// text, and checked against a snapshot the phone really builds: what the phone's cut forwards
// (WatchPayload.swift) must be in that snapshot, and every field the watch reads
// (WatchSnapshot.swift) must arrive where it reads it, as the JSON type it reads it as.
const native = path.join(__dirname, '..', '..', '..');
/** A Swift file as Git stores it: a Windows checkout may write it with CRLF line ends, which the patterns below don't expect. */
const swift = (...parts: string[]) => readFileSync(path.join(native, ...parts), 'utf8').replace(/\r\n/g, '\n');
const reader = swift('targets', '_shared', 'WatchSnapshot.swift');
const card = swift('targets', '_shared', 'WatchComplicationViews.swift');
const link = swift('modules', 'pane-widgets', 'ios', 'WatchLink.swift');
const payload = swift('modules', 'pane-widgets', 'ios', 'WatchPayload.swift');

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

/** The one match of `pattern` in a Swift file, or a failure that names what is missing. */
function found(source: string, pattern: RegExp, what: string): RegExpMatchArray {
  const matches = [...source.matchAll(new RegExp(pattern.source, 'g'))];
  if (matches.length !== 1 || !matches[0]) throw new Error(`Expected one ${what} in the Swift file, found ${matches.length}.`);
  return matches[0];
}

const names = (list: string) => [...list.matchAll(/"(\w+)"/g)].map(match => match[1] ?? '');

/** What WatchPayload.swift forwards, read from its own lines: the key lists it loops over. */
const forwards = {
  top: names(found(payload, /for key in \[([^\]]+)\] \{ cut\[key\] = root\[key\] \}/, 'list of top-level fields')[1] ?? ''),
  question: names(found(payload, /for key in \[([^\]]+)\] \{ kept\[key\] = question\[key\] \}/, 'list of question fields')[1] ?? ''),
  lists: names(found(payload, /for key in \[([^\]]+)\] \{\n\s+cut\[key\] = \(root\[key\]/, 'list of Pane lists')[1] ?? ''),
  counts: [...(found(payload, /cut\["counts"\] = \[(.+)\]\n/, 'counts line')[1] ?? '').matchAll(/"(\w+)": counts\["(\w+)"\]/g)].map(match => match[1] ?? ''),
  rows: Number(found(payload, /static let rowsOfAKind = (\d+)/, 'rowsOfAKind')[1]),
  budget: Number(found(payload, /static let largestPayload = (\d+) \* 1024/, 'largestPayload')[1]) * 1024,
};

/** `pane://pane/<id>?host=<computer>` as `<computer>:pane:<id>`, as `WatchPayload.openValue` writes it. */
function openValue(link: string): string {
  const url = new URL(link);
  const host = url.searchParams.get('host') ?? '';
  const id = url.pathname.replace(/^\/+/, '');
  return url.hostname === 'pane' && host && id ? `${host}:pane:${id}` : '';
}

/** A snapshot as WatchPayload.swift cuts it, driven by the key lists read from that file. */
function cutForWatch(snapshot: WidgetSnapshot): JsonObject {
  // SAFETY: a WidgetSnapshot is plain JSON; it is read here by key, as Swift reads it.
  const root = JSON.parse(JSON.stringify(snapshot)) as JsonObject;
  const object = (value: Json | undefined): JsonObject => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const list = (value: Json | undefined): JsonObject[] => (Array.isArray(value) ? value.map(object) : []);
  const cut: JsonObject = { seq: 1 };
  for (const key of forwards.top) cut[key] = root[key] ?? null;
  if (root.unreachable) cut.unreachable = { since: object(root.unreachable).since ?? '' };
  cut.counts = Object.fromEntries(forwards.counts.map(key => [key, object(root.counts)[key] ?? null]));
  cut.waiting = list(root.waiting).map(question => Object.fromEntries(forwards.question.flatMap(key => (key in question ? [[key, question[key] ?? null]] : []))));
  for (const key of forwards.lists) {
    cut[key] = list(root[key]).slice(0, forwards.rows).map(row => ({ name: row.name ?? '', at: row.at ?? 0, open: openValue(String(row.link ?? '')) }));
  }
  return cut;
}

const NOW = Date.parse('2026-12-03T10:24:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const clock = (at: number) => new Date(at).toISOString().slice(11, 16);

interface Asked { id: string; title: string; ui?: NotifyItem['ui']; choices?: { label: string; recommended?: boolean }[]; from?: string }

/** One computer with `working` Panes at work, `ready` ones finished and unseen, and what it asks. */
function computer(key: string, { working, ready, asked, name = (index: number) => `pane-${index}`, offlineSince }: { working: number; ready: number; asked: Asked[]; name?(index: number): string; offlineSince?: number }): MachineFeed {
  const ids = Array.from({ length: working + ready }, (_, index) => `p${index}`);
  const snapshot = {
    projects: [{ id: 1, name: 'Pane', sessions: ids.map((id, index) => ({ id, name: name(index), createdAt: ago(600), lastActivity: ago(index + 1), lastViewedAt: ago(300) })) }],
    statuses: {
      agentStatus: Object.fromEntries(ids.map((id, index) => [`tab-${id}`, index < working ? 'working' : 'idle'])),
      agentStatusSession: Object.fromEntries(ids.map(id => [`tab-${id}`, id])),
      agentType: {},
      unseen: Object.fromEntries(ids.slice(working).map(id => [id, true])),
    },
    notify: {
      machine: key, epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [],
      items: asked.map(({ from = 'checkout', ...item }, index) => ({ ui: 'options', ...item, state: 'waiting', createdAt: NOW - (index + 1) * 60_000, source: { name: from, agent: 'Claude' } })),
    },
    sessions: [],
  // SAFETY: a fixture with the fields the snapshot builder reads; the lists' other fields are not needed.
  } as unknown as MachineSnapshot;
  return { key, name: 'Studio Mac', snapshot, ...(offlineSince === undefined ? {} : { offlineSince }) };
}

const build = (feed: MachineFeed) => buildWidgetSnapshot({ computers: [{ feed, color: { light: '#2563eb', dark: '#60a5fa' }, history: null }], updatedAt: NOW, now: NOW, clock });

const everyKind: Asked[] = [
  { id: 'q-approve', title: 'Q-41: Approve plan v2?', ui: 'approve' },
  { id: 'q-two', title: 'Q-40: Merge now?', choices: [{ label: 'Merge', recommended: true }, { label: 'Wait' }] },
  { id: 'q-three', title: 'Q-38: Which cache?', choices: [{ label: 'Redis' }, { label: 'In-memory' }, { label: 'Skip caching' }] },
  { id: 'q-ask', title: 'Q-36: What should the title be?', ui: 'ask' },
];
/** A snapshot with every kind of question and both lists, and one from a computer that stopped answering. */
const samples = [cutForWatch(build(computer('devbox', { working: 8, ready: 2, asked: everyKind }))), cutForWatch(build(computer('devbox', { working: 1, ready: 0, asked: [], offlineSince: NOW - 44 * 60_000 })))];

describe('the watch reads the snapshot the phone builds', () => {
  it('accepts the version the phone writes', () => {
    expect(reader).toContain(`static let supportedVersion = ${WIDGET_SNAPSHOT_VERSION}`);
  });

  it('is sent only fields the phone\'s snapshot has', () => {
    const snapshot = build(computer('devbox', { working: 8, ready: 2, asked: everyKind }));
    for (const key of forwards.top) expect(snapshot).toHaveProperty(key);
    for (const key of forwards.counts) expect(snapshot.counts).toHaveProperty(key);
    for (const question of snapshot.waiting) for (const key of forwards.question) expect(question).toHaveProperty(key);
    expect(forwards.lists).toEqual(['working', 'ready']);
    for (const key of forwards.lists) expect(snapshot).toHaveProperty(key);
    expect(snapshot.working[0]).toMatchObject({ name: expect.any(String), at: expect.any(Number), link: expect.stringMatching(/^pane:\/\/pane\//) });
    // The phone keeps more rows than the watch lists, so the watch can say how many more there are.
    expect(snapshot.working.length).toBeGreaterThan(forwards.rows);
    expect(samples[0]?.working).toHaveLength(forwards.rows);
  });

  it('reads every field where the phone puts it, as the type the phone writes', () => {
    // Where each of the reader's dictionaries comes from in the payload.
    const questions = samples.flatMap(sample => sample.waiting as JsonObject[]);
    const containers: Record<string, JsonObject[]> = {
      root: samples,
      counts: samples.map(sample => sample.counts as JsonObject),
      unreachable: samples.flatMap(sample => (sample.unreachable ? [sample.unreachable as JsonObject] : [])),
      row: samples.flatMap(sample => [...(sample.working as JsonObject[]), ...(sample.ready as JsonObject[])]),
      question: questions,
      answer: questions.flatMap(question => [...(question.quick as JsonObject[]), ...(question.options as JsonObject[])]),
    };
    // `fields` is a question in `question(_:)` and one answer in `answers(_:)`.
    const inQuestion = reader.slice(reader.indexOf('private static func question('), reader.indexOf('private static func quick('));
    const inAnswers = reader.slice(reader.indexOf('private static func answers('), reader.indexOf('private static func wholeNumber('));
    const sourceOf = (name: string, at: number): string => {
      if (name !== 'fields') return name;
      const line = reader.slice(reader.lastIndexOf('\n', at), reader.indexOf('\n', at));
      return inAnswers.includes(line) && !inQuestion.includes(line) ? 'answer' : 'question';
    };
    const jsonType: Record<string, string> = { String: 'string', Bool: 'boolean', NSNumber: 'number', time: 'number', wholeNumber: 'number', '[String: Any]': 'object', '[Any]': 'array', rows: 'array', quick: 'array', answers: 'array' };
    const typeOf = (value: Json) => (Array.isArray(value) ? 'array' : typeof value);

    const reads = [
      ...[...reader.matchAll(/(\w+)\??\["(\w+)"\] as\? (String|Bool|NSNumber|\[String: Any\]|\[Any\])/g)].map(match => ({ from: sourceOf(match[1] ?? '', match.index), field: match[2] ?? '', as: match[3] ?? '' })),
      ...[...reader.matchAll(/\b(time|wholeNumber|rows|quick|answers)\((\w+)\["(\w+)"\]\)/g)].map(match => ({ from: sourceOf(match[2] ?? '', match.index), field: match[3] ?? '', as: match[1] ?? '' })),
    ];
    // Every dictionary access in the reader is one of those two shapes: none goes unchecked.
    expect(reads).toHaveLength([...reader.slice(0, reader.indexOf('// MARK: - What the views say')).matchAll(/\w\??\["\w+"\]/g)].length);
    expect(reads.length).toBeGreaterThan(20);

    for (const read of reads) {
      const holders = (containers[read.from] ?? []).filter(holder => holder[read.field] !== undefined && holder[read.field] !== null);
      // Sent by the phone at least once, in the place the watch looks for it...
      expect(holders.length, `the watch reads ${read.from}["${read.field}"], which the phone never sends`).toBeGreaterThan(0);
      // ...and always as the type the watch reads, or it would fall back without a word.
      for (const holder of holders) expect(typeOf(holder[read.field] ?? null), `${read.from}["${read.field}"]`).toBe(jsonType[read.as]);
    }
  });

  it('gets a send number with every snapshot', () => {
    expect(payload).toContain('["seq": NSNumber(value: number)]');
    expect(link).toContain('WatchPayload.cut(json, number: WatchLink.nextNumber())');
  });
});

describe('the size of what the watch is sent', () => {
  const bytes = (cut: JsonObject) => new TextEncoder().encode(JSON.stringify(cut)).length;
  const long = (length: number, word: string) => word.repeat(Math.ceil(length / word.length)).slice(0, length);

  it('stays under the budget for the worst snapshot Pane\'s own limits allow', () => {
    // Pane refuses a title over 160 characters and warns past four choices; the phone keeps six
    // questions and twelve Panes of a kind. Names and choices here are far longer than any real one.
    const asked: Asked[] = Array.from({ length: 12 }, (_, index) => ({
      id: `q-${index}-${long(48, 'id')}`,
      title: long(160, `Q-${index}: which of these should the agent do next? `),
      from: long(80, 'a-session-with-a-very-long-name-'),
      choices: Array.from({ length: 4 }, (_unused, choice) => ({ label: long(80, `choice ${choice} with many words `), recommended: choice === 0 })),
    }));
    const worst = build(computer('a-computer-with-a-long-saved-id', { working: 20, ready: 20, asked, name: index => long(100, `pane-${index}-with-a-very-long-branch-name-`) }));
    expect(worst.waiting).toHaveLength(6);
    expect(worst.working).toHaveLength(12);
    const size = bytes(cutForWatch(worst));
    expect(size).toBeGreaterThan(6_000);
    // A third of the budget, so a later field has room without anyone noticing too late.
    expect(size).toBeLessThan(forwards.budget / 2);
    expect(forwards.budget).toBe(32 * 1024);
  });

  it('is cut down on the phone when choices are longer than any limit, since none is enforced', () => {
    const asked: Asked[] = Array.from({ length: 6 }, (_, index) => ({ id: `q-${index}`, title: `Q-${index}: pick one`, choices: [{ label: long(4_000, 'a ') }, { label: long(4_000, 'b ') }] }));
    expect(bytes(cutForWatch(build(computer('devbox', { working: 1, ready: 0, asked }))))).toBeGreaterThan(forwards.budget);
    // So WatchPayload.swift drops Recents, then questions from the end, and says what it dropped.
    expect(payload).toContain('if text.utf8.count > largestPayload {');
    expect(payload).toContain('waiting.removeLast()');
    expect(link).toContain('if let dropped = cut.dropped {');
  });
});

describe('the buttons the watch offers', () => {
  it('are Deny then Approve for a plain approval', () => {
    expect(quickAnswers({ ui: 'approve' })).toEqual([{ label: 'Deny', value: 'deny' }, { label: 'Approve', value: 'approve', recommended: true }]);
  });

  it('are none when one tap can\'t answer', () => {
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] })).toEqual([]);
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'A' }] })).toEqual([]);
    expect(quickAnswers({ ui: 'options', questions: [], choices: [{ label: 'A' }, { label: 'B' }] })).toEqual([]);
    expect(quickAnswers({ ui: 'ask' })).toEqual([]);
    expect(quickAnswers({ ui: 'secret' })).toEqual([]);
    expect(quickAnswers({ ui: 'info' })).toEqual([]);
    expect(quickAnswers({ ui: 'approve', lease: {} as never })).toEqual([]);
    expect(quickAnswers({ ui: 'approve', agentPrompt: {} as never })).toEqual([]);
  });

  it('are never offered for an agent\'s own prompt, which arrives as two choices', () => {
    // "Allow this command?" comes as Yes and No, and the command is not on the card.
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'Yes' }, { label: 'No' }], agentPrompt: {} as never })).toEqual([]);
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }], agentPrompt: { inTerminal: true } as never })).toEqual([]);
  });

  it('fill only the choice marked as recommended, and put it on the right', () => {
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'Close all' }, { label: 'Keep', recommended: true }] })).toEqual([{ label: 'Close all', value: 'choice:Close all' }, { label: 'Keep', value: 'choice:Keep', recommended: true }]);
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'Merge', recommended: true }, { label: 'Wait' }] })).toEqual([{ label: 'Wait', value: 'choice:Wait' }, { label: 'Merge', value: 'choice:Merge', recommended: true }]);
    // No choice marked: the order given, and neither filled.
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'Merge' }, { label: 'Wait' }] })).toEqual([{ label: 'Merge', value: 'choice:Merge' }, { label: 'Wait', value: 'choice:Wait' }]);
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'A', recommended: true }, { label: 'B', recommended: true }] }).some(answer => answer.recommended)).toBe(false);
  });

  it('reach the watch with the mark that fills one, and only while the data is fresh', () => {
    expect(reader).toContain('fields["recommended"]');
    expect(card).toContain('snapshot.canAnswer(now: now)');
    expect(card).toContain('prominent: top.quick[1].recommended');
  });

  it('are every choice in the watch app, the recommended one first and marked', () => {
    expect(oneTapAnswers({ ui: 'approve' })).toEqual([{ label: 'Approve', value: 'approve', recommended: true }, { label: 'Deny', value: 'deny' }]);
    expect(oneTapAnswers({ ui: 'options', choices: [{ label: 'Redis' }, { label: 'In-memory' }, { label: 'Skip caching' }] })).toEqual([{ label: 'Redis', value: 'choice:Redis' }, { label: 'In-memory', value: 'choice:In-memory' }, { label: 'Skip caching', value: 'choice:Skip caching' }]);
    expect(oneTapAnswers({ ui: 'options', choices: [{ label: 'Close all' }, { label: 'Keep', recommended: true }, { label: 'Later' }] })).toEqual([{ label: 'Keep', value: 'choice:Keep', recommended: true }, { label: 'Close all', value: 'choice:Close all' }, { label: 'Later', value: 'choice:Later' }]);
    expect(oneTapAnswers({ ui: 'ask' })).toEqual([]);
    expect(oneTapAnswers({ ui: 'options', questions: [], choices: [{ label: 'A' }] })).toEqual([]);
    expect(oneTapAnswers({ ui: 'options', choices: [{ label: 'Yes' }, { label: 'No' }], agentPrompt: {} as never })).toEqual([]);
    expect(oneTapAnswers({ ui: 'approve', lease: {} as never })).toEqual([]);
  });

  it('each send back a value the phone turns into an answer', () => {
    const offered = [...quickAnswers({ ui: 'approve' }), ...quickAnswers({ ui: 'options', choices: [{ label: 'Merge' }, { label: 'Wait' }] })];
    for (const { value } of offered) expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value })).not.toBeNull();
    // In the snapshot each value names the question's version, which the watch sends back untouched.
    for (const { value } of offered) expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: versionedValue(4, value) })?.command).toMatchObject({ type: 'answer', version: 4 });
  });

  it('are passed through by the watch as they came, version and all', () => {
    // The watch itself only ever writes these two values; every other one is a button's, sent back whole.
    expect(card).toContain('PaneAnswerIntent(question: top.id, value: quick.value)');
    expect(readFileSync(path.join(native, 'targets', 'watch', 'QuestionPage.swift'), 'utf8')).toContain('model.send(option.value, to: question.id)');
  });
});

describe('the watch app opening', () => {
  it('draws its first screen without waiting for a clock', () => {
    // With a TimelineView around the first screen, a cold start with a question waiting could stay
    // on the launch image for over a minute (measured in the simulator).
    const home = readFileSync(path.join(native, 'targets', 'watch', 'HomeView.swift'), 'utf8');
    expect(home).not.toMatch(/TimelineView\s*\(/);
  });
});

describe('a tap in the watch app', () => {
  const app = readFileSync(path.join(native, 'targets', 'watch', 'PaneWatchApp.swift'), 'utf8');
  const screens = ['HomeView.swift', 'QuestionPage.swift', 'WatchLists.swift'].map(file => readFileSync(path.join(native, 'targets', 'watch', file), 'utf8')).join('\n');

  it('never lands on a disabled control or a link with no destination', () => {
    // A disabled button and a NavigationLink that finds no destination both do nothing, silently.
    expect(screens).not.toContain('.disabled(');
    expect(screens).not.toContain('NavigationLink');
  });

  it('says what it is doing before anything is sent', () => {
    const send = app.slice(app.indexOf('func send(_ value: String, to id: String)'));
    expect(send.indexOf('say(')).toBeGreaterThan(0);
    expect(send.indexOf('say(')).toBeLessThan(send.indexOf('Task {'));
  });

  it('opens a Pane row on the iPhone in the form the phone reads', () => {
    expect(screens).toContain(`model.send("${WATCH_OPEN}", to: open)`);
    // The value the phone's cut writes for a real row is one `openTargetForWatch` takes apart again.
    expect(payload).toContain('"open": WatchPayload.openValue(row["link"] as? String)');
    expect(payload).toContain('"\\(host):pane:\\(id)"');
    const row = (samples[0]?.working as JsonObject[])[0];
    expect(row?.open).toBe('devbox:pane:p0');
    expect(openTargetForWatch(String(row?.open))).toEqual({ hostProfileId: 'devbox', paneId: 'p0' });
  });

  it('opens a question on the iPhone by the id the phone gave it', () => {
    // "Open on iPhone" sends the question's own id with the value the phone treats as "open".
    expect(screens).toContain(`WatchQuickAnswer(label: "Open on iPhone", value: "${WATCH_OPEN}")`);
    const question = (samples[0]?.waiting as JsonObject[]).find(asked => String(asked.id).endsWith('q-approve'));
    expect(question?.id).toBe('devbox:question:q-approve');
    expect(openTargetForWatch(String(question?.id))).toEqual({ hostProfileId: 'devbox', notifyId: 'q-approve' });
    // An id that names neither a question nor a Pane opens nothing.
    expect(openTargetForWatch('devbox')).toBeNull();
  });

  it('checks the link with a message the iPhone answers without JavaScript', () => {
    expect(app).toContain('["ping": true]');
    expect(link).toContain('message["ping"] != nil');
    expect(link).toContain('"status": "pong"');
  });
});
