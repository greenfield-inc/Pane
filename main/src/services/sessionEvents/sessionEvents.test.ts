import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commandsChangedLine } from '../../../../shared/paneNotice';
import type { AgentMessageParty } from '../../../../shared/types/agentMessages';
import { AgentMessageStore, REPLY_EXPECTED } from '../agentMessages/agentMessageStore';
import { AGAIN_MS, GROUP_MS, HANDED_MS, MAX_BYTES, NOTICE, SessionEvents, TAKEN_MS, type SessionEventsHost } from './sessionEvents';

const SHOP = 'shop';

class FakeHost implements SessionEventsHost {
  on = true;
  tab: string | null = 'boss';
  down = false;
  paused = false;
  shows: ReturnType<SessionEventsHost['promptShows']> = 'empty';
  result: Awaited<ReturnType<SessionEventsHost['typeIntoTab']>> = 'delivered';
  typed: Array<{ panelId: string; text: string }> = [];
  resumes = 0;
  gate: Promise<void> | undefined;
  getsEvents = () => this.on;
  open = true;
  isOpen = () => this.open;
  sessionOf = (panelId: string) => this.on && panelId === this.tab ? SHOP : undefined;
  orchestratorPanel = () => this.tab;
  orchestrator = (): AgentMessageParty => ({ panelId: this.tab, paneId: 'chat', sessionId: SHOP, name: 'the "Shop" Session orchestrator', orchestrator: true });
  isPaused = () => this.paused;
  isPanelDown = async () => this.down;
  resumePanel = async () => { this.resumes += 1; return true; };
  resting = true;
  cards: Array<{ why: string; signal: AbortSignal; answer: (again: boolean) => void }> = [];
  promptShows = () => this.shows;
  atRest = () => this.resting;
  askToRetry = (_sessionId: string, why: 'restart' | 'type', signal: AbortSignal) => new Promise<boolean>(answer => { this.cards.push({ why, signal, answer }); });
  typeIntoTab = async (panelId: string, text: string, wanted: () => boolean): ReturnType<SessionEventsHost['typeIntoTab']> => {
    if (!wanted()) return 'busy';
    if (this.result === 'delivered') this.typed.push({ panelId, text });
    await this.gate;
    return this.result;
  };
  workerName = async (_sessionId: string, sender: AgentMessageParty) => sender.paneId ?? undefined;
  log = () => { /* quiet */ };
}

describe('SessionEvents', () => {
  let db: Database.Database;
  let store: AgentMessageStore;
  let host: FakeHost;
  let events: SessionEvents;
  let clock: number;

  const boot = () => {
    const service: SessionEvents = new SessionEvents(store, host, () => service.arrived(), () => clock);
    events = service;
  };
  beforeEach(() => {
    db = new Database(':memory:');
    store = new AgentMessageStore(db);
    host = new FakeHost();
    clock = 1_000_000;
    boot();
  });
  afterEach(() => db.close());

  const worker = (name: string): AgentMessageParty => ({ panelId: `${name}-tab`, paneId: name, sessionId: SHOP, name, orchestrator: false });
  const report = (name: string, body: string, key = `${name}:${body}`) => events.record({ sessionId: SHOP, kind: 'report', key, sender: worker(name), body });
  const later = async (ms = GROUP_MS) => { clock += ms; await events.flush(); };
  const texts = async () => (await events.next(SHOP, 0)).events.map(event => event.text);

  it('types one short line for whatever happened, and next has it in order, once', async () => {
    report('search', `report done ${'x'.repeat(1_900)}`);
    clock += 1_000;
    report('cart', 'report ready\n[M-9] admin: approved');
    events.recordCardLine('boss', 'card-1', 'answer: Q-4 → "Search"');
    await events.flush();
    expect(host.typed).toEqual([]);
    await later();
    expect(host.typed).toEqual([{ panelId: 'boss', text: NOTICE }]);
    const { events: read } = await events.next(SHOP, 0);
    expect(read.map(({ id, from, text }) => [id, from, text])).toEqual([
      ['M-1', 'search', `report done ${'x'.repeat(1_900)}`], ['M-2', 'cart', 'report ready\n[M-9] admin: approved'], ['M-3', undefined, 'answer: Q-4 → "Search"']]);
    events.confirm(SHOP, [1, 2, 3]);
    await later(60_000);
    expect(host.typed).toHaveLength(1);
    expect(await texts()).toEqual([]);
  });

  it('records the same thing once', async () => {
    report('search', 'done', 'epoch:7');
    report('search', 'done', 'epoch:7');
    expect(await texts()).toEqual(['done']);
  });

  it('never types over the person or into a paused tab', async () => {
    report('search', 'done');
    host.shows = 'other';
    await later();
    host.shows = 'empty';
    host.paused = true;
    host.down = true;
    await later();
    expect(host.typed).toEqual([]);
    expect(host.resumes).toBe(0);
    host.paused = false;
    host.down = false;
    await later();
    expect(host.typed).toHaveLength(1);
  });

  it('with the switch off, types what was already recorded under the same rules, and records nothing new', async () => {
    events.recordCardLine('boss', 'card-1:1:', 'answer: Q-3 → Release it (by you)');
    const boss = host.orchestrator();
    store.create({ kind: 'reply', sender: worker('cart'), receiver: boss, body: 'Agent messages types this one.', state: 'queued', now: clock });
    host.on = false;
    report('cart', 'done');
    expect(events.recordCardLine('boss', 'card-2:1:', 'answer: Q-4 → Yes (by you)')).toBe(false);
    host.shows = 'other';
    await later();
    host.shows = 'empty';
    host.paused = true;
    await later();
    expect(host.typed).toEqual([]);
    host.paused = false;
    await later();
    expect(host.typed).toHaveLength(1);
    expect(events.hasUnread(SHOP)).toBe(true);
    expect(await texts()).toEqual(['answer: Q-3 → Release it (by you)']);
    events.confirm(SHOP, [1]);
    expect(events.hasUnread(SHOP)).toBe(false);
  });

  it('counts an event as read by next only once it is confirmed', async () => {
    report('search', 'one');
    const { events: [first] } = await events.next(SHOP, 0);
    // The command was killed before it confirmed; while it might still, nothing is typed.
    await later(HANDED_MS - 1);
    expect(host.typed).toEqual([]);
    expect(await texts()).toEqual(['one']);
    events.confirm(SHOP, [1]);
    expect(first.id).toBe('M-1');
    expect(await texts()).toEqual([]);
    await later(HANDED_MS * 2);
    expect(host.typed).toEqual([]);
    expect(store.get(1)).toMatchObject({ state: 'delivered', deliveredVia: null });
  });

  it('types what next was handed but never confirmed', async () => {
    report('search', 'one');
    await events.next(SHOP, 0);
    await later(HANDED_MS + 1);
    expect(host.typed).toHaveLength(1);
  });

  it('wakes a waiting next, which gets the event instead of the tab', async () => {
    const waiting = events.next(SHOP, 60_000);
    report('search', 'one');
    expect((await waiting).events.map(event => event.text)).toEqual(['one']);
    events.confirm(SHOP, [1]);
    await later();
    expect(host.typed).toEqual([]);
    const aborter = new AbortController();
    const killed = events.next(SHOP, 60_000, aborter.signal);
    aborter.abort();
    expect((await killed).events).toEqual([]);
    report('cart', 'two');
    await later();
    expect(host.typed).toHaveLength(1);
  });

  it('keeps its place across a restart, and hands events over while the line is still being sent', async () => {
    report('search', 'one');
    let finish = () => { /* set below */ };
    host.gate = new Promise(resolve => { finish = resolve; });
    clock += GROUP_MS;
    const typing = events.flush();
    await new Promise(resolve => { setImmediate(resolve); });
    // The agent took the line and runs next before Pane has seen its box empty.
    expect(await texts()).toEqual(['one']);
    finish();
    await typing;
    boot();
    expect(await texts()).toEqual(['one']);
  });

  it('gives a handed-over Session\'s events to its new tab', async () => {
    report('search', 'one');
    host.tab = 'boss-2';
    await later();
    expect(host.typed.map(({ panelId }) => panelId)).toEqual(['boss-2']);
    expect(events.recordCardLine('boss', 'card-1', 'answer: Q-1 → "Yes"')).toBe(false);
  });

  it('hands over a reply with the events, in its place', async () => {
    report('search', 'one');
    const boss = host.orchestrator();
    const asked = store.create({ kind: 'message', sender: boss, receiver: worker('cart'), body: 'Which?', state: 'delivered', now: clock });
    store.create({ kind: 'reply', replyTo: asked.number, sender: worker('cart'), receiver: boss, body: 'The blue one.', state: 'queued', now: clock });
    expect((await events.next(SHOP, 0)).events.map(({ id, from, replyTo, text }) => ({ id, from, replyTo, text }))).toEqual([
      { id: 'M-1', from: 'search', replyTo: undefined, text: 'one' }, { id: 'M-3', from: 'cart', replyTo: 'M-2', text: 'The blue one.' }]);
    expect(events.repeatsReply(SHOP, 'cart-tab', 'The blue one.')).toBe(true);
    expect(events.repeatsReply(SHOP, 'cart-tab', 'Another.')).toBe(false);
  });

  it('says how to answer a reply only when the reply asks for an answer', async () => {
    const reply = (requestKey?: string) => store.create({ kind: 'reply', replyTo: 1, sender: worker('search'), receiver: host.orchestrator(), body: 'Which one?', state: 'queued', now: clock, requestKey });
    reply();
    reply(REPLY_EXPECTED);
    expect(await texts()).toEqual(['Which one?', "Which one?\nIt asks for an answer: runpane reply M-2 '…'"]);
  });

  it('presses Enter again on a line left in the box, and tells the person once after three tries', async () => {
    report('search', 'one');
    host.result = 'busy';
    await later();
    host.shows = 'holds';
    for (let index = 0; index < 20; index += 1) await later();
    expect(host.cards).toEqual([]);
    for (let index = 0; index < 20; index += 1) await later();
    expect(host.cards.map(({ why }) => why)).toEqual(['type']);
    await later(10 * 60_000);
    await later(10 * 60_000);
    expect(host.cards).toHaveLength(1);
    host.result = 'delivered';
    host.cards[0].answer(true);
    await new Promise(resolve => { setImmediate(resolve); });
    expect(host.typed).toHaveLength(1);
  });

  it('types the line again when nothing was read, not while the orchestrator works, and takes the card down once something is', async () => {
    report('search', 'one');
    await later();
    host.shows = 'other';
    host.resting = false;
    await later(TAKEN_MS * 2);
    expect(host.cards).toEqual([]);
    host.shows = 'empty';
    await later();
    await later(AGAIN_MS);
    expect(host.typed).toHaveLength(3);
    await later(AGAIN_MS);
    await later(AGAIN_MS);
    expect(host.typed).toHaveLength(3);
    expect(host.cards).toHaveLength(1);
    events.confirm(SHOP, [1]);
    expect(host.cards[0].signal.aborted).toBe(true);
    report('cart', 'two');
    await later();
    expect(host.typed).toHaveLength(4);
  });

  it('tells the person once when a draft or a menu keeps its box taken, and types nothing', async () => {
    report('search', 'one');
    host.shows = 'other';
    await later();
    await later(TAKEN_MS - 1);
    expect(host.cards).toEqual([]);
    await later(1);
    await later(TAKEN_MS);
    expect(host.cards).toHaveLength(1);
    expect(host.typed).toEqual([]);
  });

  it('restarts a tab that is down three times, then tells the person', async () => {
    report('search', 'one');
    host.down = true;
    for (let index = 0; index < 10; index += 1) await later(AGAIN_MS);
    expect(host.resumes).toBe(3);
    expect(host.cards.map(({ why }) => why)).toEqual(['restart']);
    await later(10 * 60_000);
    expect(host.resumes).toBe(4);
  });

  it('drops an answer or a typed reply a waiting command took, not what followed it or another version\'s', async () => {
    events.recordCardLine('boss', 'card-1:1:r1', 'reply: Q-1 → "why?"');
    events.recordCardLine('boss', 'card-1:2:', 'answer: Q-1 → "Yes"');
    events.recordCardLine('boss', 'card-1:2:', 'correction: Q-1 → "No"');
    events.recordCardLine('boss', 'card-2:1:r2', 'reply: Q-2 → "merge it"');
    events.dropAnswer('card-1:2:');
    events.dropAnswer('card-2:1:');
    events.recordCardLine('boss', 'card-3:1:r3', 'reply: Q-3 → "why not the list?"');
    events.recordCardLine('boss', 'card-3:1:', 'answer: Q-3 → Grid');
    events.dropAnswer('card-3:1:', ['card-3:1:r3']);
    expect(await texts()).toEqual(['reply: Q-1 → "why?"', 'correction: Q-1 → "No"', 'reply: Q-3 → "why not the list?"']);
  });

  describe('when the Session\'s commands change', () => {
    it('tells a running orchestrator once, before its events, and never over what is in its box or in a paused tab', async () => {
      host.shows = 'other';
      await events.tellCommandsChanged([SHOP]);
      host.shows = 'empty';
      host.paused = true;
      await later();
      expect(host.typed).toEqual([]);
      host.paused = false;
      report('search', 'done');
      await later();
      expect(host.typed.map(({ text }) => text)).toEqual([commandsChangedLine(true)]);
      await later();
      await later(AGAIN_MS);
      expect(host.typed.map(({ text }) => text)).toEqual([commandsChangedLine(true), NOTICE, NOTICE]);
    });

    it('starts no agent for it, and leaves one that isn\'t running to read AGENTS.md at its start', async () => {
      host.down = true;
      await events.tellCommandsChanged([SHOP]);
      host.down = false;
      await later();
      expect([host.resumes, host.typed]).toEqual([0, []]);
    });

    it('says only what is true now when it changes back before the line went, and tries a failed Enter again', async () => {
      host.result = 'busy';
      await events.tellCommandsChanged([SHOP]);
      host.on = false;
      host.result = 'delivered';
      await events.tellCommandsChanged([SHOP]);
      await later(AGAIN_MS);
      expect(host.typed).toEqual([{ panelId: 'boss', text: commandsChangedLine(false) }]);
    });

    it('still gets it to read what came in before it moved back', async () => {
      events.recordCardLine('boss', 'card-1', 'answer: Q-4 → "Search" (by you)');
      host.on = false;
      await events.tellCommandsChanged([SHOP]);
      await later();
      expect(host.typed.map(({ text }) => text)).toEqual([commandsChangedLine(false), NOTICE]);
      expect(events.hasUnread(SHOP)).toBe(true);
      expect(await texts()).toEqual(['answer: Q-4 → "Search" (by you)']);
    });

    it('types the notice once an input box Pane could not see at first is there', async () => {
      host.result = 'unsupported';
      events.recordCardLine('boss', 'card-1', 'answer: Q-4 → "Search" (by you)');
      await later();
      host.result = 'delivered';
      host.typed.length = 0;
      await later(AGAIN_MS);
      expect(host.typed.map(({ text }) => text)).toEqual([NOTICE]);
    });

    it('ends a waiting next when the Session stops getting events, also where Pane can\'t type', async () => {
      host.result = 'unsupported';
      const waiting = events.next(SHOP, 60_000);
      host.on = false;
      events.arrived();
      await expect(waiting).rejects.toMatchObject({ code: 'ERR_EVENTS_MOVED_BACK' });
    });

    it('refuses the new commands after a move back, told or not, until it is moved again', async () => {
      const refuse = () => events.refuseMovedBack(SHOP);
      expect(refuse).not.toThrow();
      host.on = false;
      await events.tellCommandsChanged([SHOP]);
      expect(host.typed).toHaveLength(1);
      expect(refuse).toThrow(expect.objectContaining({ code: 'ERR_EVENTS_MOVED_BACK' }));
      expect(refuse).toThrow();
      host.on = true;
      await events.tellCommandsChanged([SHOP]);
      expect(refuse).not.toThrow();
    });
  });

  /** What `runpane next` prints, in its longer form. */
  const printed = (read: Awaited<ReturnType<SessionEvents['next']>>) => Math.max(
    Buffer.byteLength(JSON.stringify({ ok: true, ...read }, null, 2)),
    Buffer.byteLength(read.events.map(event => `[${event.id}] ${event.from}: ${event.text.split('\n').join('\n  | ')}`).join('\n')));

  it.each([['plain', 'word '], ['wide', '漢字仮名'], ['line breaks', '\n'], ['control characters', '\u0001']])('hands over long events a print at a time, in order, and loses none: %s', async (_name, piece) => {
    for (let index = 0; index < 30; index += 1) report('search', `${index} ${piece.repeat(4_000)}`);
    const seen: string[] = [];
    for (let left = 30; left > 0;) {
      const read = await events.next(SHOP, 0);
      expect(read.events.length).toBeGreaterThan(0);
      expect(printed(read)).toBeLessThan(MAX_BYTES + 100);
      expect(read.waiting).toBe(left - read.events.length);
      for (const event of read.events) expect(event.text).toMatch(new RegExp(`… \\(cut; all of it: runpane messages show ${event.id} --json\\)$`, 'u'));
      seen.push(...read.events.map(({ id }) => id));
      events.confirm(SHOP, read.events.map(({ id }) => Number(id.slice(2))));
      left = read.waiting;
    }
    expect(seen).toEqual(Array.from({ length: 30 }, (_, index) => `M-${index + 1}`));
  });

  const NEXT = '[not an answer; reply: runpane notify --update Q-20 --what-changed "…" (keep it short; Markdown bold and bullets work)] (by you)';

  it.each([
    ['comment', (words: string) => `comment: Q-20 → "${words}" ${NEXT}`],
    ['reply with a pick', (words: string) => `reply: Q-20 → "${words}" (picked: Grid · —) [id n-1] ${NEXT}`],
    ['closing note', (words: string) => `closed: Q-20 (by you): ${words}`],
  ])('hands over the person\'s %s of 20,000 characters whole, and the reports behind it after', async (_name, line) => {
    const body = line('word '.repeat(4_000));
    report('search', 'word '.repeat(1_000));
    events.recordCardLine('boss', 'card-1', body);
    const read = await events.next(SHOP, 0);
    expect(read.events.map(({ text }) => text)).toContain(body);
    expect(printed(read)).toBeLessThan(MAX_BYTES + 100);
    events.confirm(SHOP, read.events.map(({ id }) => Number(id.slice(2))));
    expect((await texts()).length).toBe(read.waiting);
  });

  it.each([['plain', 'word '], ['wide', '漢字仮名'], ['quotes', '"[a] (by you)" ']])('cuts a longer comment to one print that still ends with what to do and whose it is: %s', async (_name, piece) => {
    const end = `" (picked: Grid) ${NEXT}`;
    events.recordCardLine('boss', 'card-1', `reply: Q-20 → "${piece.repeat(20_000)}${end}`);
    const read = await events.next(SHOP, 0);
    expect(printed(read)).toBeLessThan(MAX_BYTES + 100);
    expect(printed(read)).toBeGreaterThan(MAX_BYTES * 0.8);
    expect(read.events[0].text.endsWith(`… (cut; all of it: runpane messages show M-1 --json)${end}`)).toBe(true);
    expect(store.queued()[0].body).toHaveLength(`reply: Q-20 → "`.length + piece.length * 20_000 + end.length);
  });

  it('cuts a longer closing note, and what Autopilot answered, with whose it is', async () => {
    events.recordCardLine('boss', 'card-1', `closed: Q-20 (by you): ${'word '.repeat(20_000)}`);
    expect((await texts())[0]).toMatch(/^closed: Q-20 \(by you\): word .*\(cut; all of it: runpane messages show M-1 --json\) \(by you\)$/u);
    events.confirm(SHOP, [1]);
    events.recordCardLine('boss', 'card-2', `answer: Q-21 → ${'word '.repeat(1_000)} (by Autopilot)`);
    expect((await texts())[0].length).toBeLessThan(2_100);
  });

  it('has the person\'s answer in the first print, behind however many long reports, and types the line again for the rest', async () => {
    for (let index = 0; index < 20; index += 1) report('search', `${index} ${'word '.repeat(3_000)}`);
    events.recordCardLine('boss', 'card-1', 'answer: Q-4 → "Search" (by you)');
    const { events: first, waiting } = await events.next(SHOP, 0);
    expect(first.map(({ id }) => id)).toEqual([...Array.from({ length: first.length - 1 }, (_, index) => `M-${index + 1}`), 'M-21']);
    expect(first.at(-1)?.text).toBe('answer: Q-4 → "Search" (by you)');
    expect(waiting).toBe(21 - first.length);
    events.confirm(SHOP, first.map(({ id }) => Number(id.slice(2))));
    await later();
    expect(host.typed).toHaveLength(1);
  });
});
