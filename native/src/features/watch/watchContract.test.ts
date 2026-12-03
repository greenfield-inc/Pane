import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { oneTapAnswers, quickAnswers } from '@/features/widgets/buildSnapshot';
import { versionedValue, WIDGET_SNAPSHOT_VERSION } from '@/features/widgets/widgetSnapshot';

import { commandForWatchAnswer, openTargetForWatch } from './watchAnswers';

// The watch targets and the phone's WatchLink have no test target, and a field name that drifts
// leaves every watch on "Open Pane on iPhone" with nothing failing. So the Swift files are read
// as text: they must name every field of the snapshot the watch draws from.
const native = path.join(__dirname, '..', '..', '..');
const reader = readFileSync(path.join(native, 'targets', '_shared', 'WatchSnapshot.swift'), 'utf8');
const card = readFileSync(path.join(native, 'targets', '_shared', 'WatchComplicationViews.swift'), 'utf8');
const link = readFileSync(path.join(native, 'modules', 'pane-widgets', 'ios', 'WatchLink.swift'), 'utf8');

describe('the watch reads the snapshot the phone builds', () => {
  it('accepts the version the phone writes', () => {
    expect(reader).toContain(`static let supportedVersion = ${WIDGET_SNAPSHOT_VERSION}`);
  });

  it('is sent, and reads, the same fields', () => {
    for (const field of ['version', 'updatedAt', 'state']) {
      expect(link).toContain(`"${field}"`);
      expect(reader).toContain(`root["${field}"]`);
    }
    expect(link).toContain('root["unreachable"]');
    expect(reader).toContain('root["unreachable"]');
    for (const count of ['needs', 'working', 'ready']) {
      expect(link).toContain(`counts["${count}"]`);
      expect(reader).toContain(`counts["${count}"]`);
    }
    expect(link).toContain('["id", "kind", "from", "question", "at", "quick", "options", "reply"]');
    for (const field of ['id', 'kind', 'from', 'question', 'at', 'quick', 'options', 'reply']) expect(reader).toContain(`fields["${field}"]`);
    // The Panes under Working and Ready in the watch app's Recents: a name and a time each.
    expect(link).toContain('for key in ["working", "ready"]');
    for (const list of ['working', 'ready']) expect(reader).toContain(`root["${list}"]`);
    // What a tap on such a row sends back, so the iPhone can open the Pane.
    expect(link).toContain('"open": WatchLink.openValue(row["link"] as? String)');
    expect(reader).toContain('row["open"]');
    for (const field of ['name', 'at']) {
      expect(link).toContain(`"${field}": row["${field}"]`);
      expect(reader).toContain(`row["${field}"]`);
    }
    expect(reader).toContain('root["seq"]');
    expect(link).toContain('"seq"');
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
    expect(screens).toContain('model.send("open", to: open)');
    expect(openTargetForWatch('devbox:pane:apk')).toEqual({ hostProfileId: 'devbox', paneId: 'apk' });
  });

  it('checks the link with a message the iPhone answers without JavaScript', () => {
    expect(app).toContain('["ping": true]');
    expect(link).toContain('message["ping"] != nil');
    expect(link).toContain('"status": "pong"');
  });
});
