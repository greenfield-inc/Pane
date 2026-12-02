import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { oneTapAnswers, quickAnswers } from '@/features/widgets/buildSnapshot';
import { WIDGET_SNAPSHOT_VERSION } from '@/features/widgets/widgetSnapshot';

import { commandForWatchAnswer } from './watchAnswers';

// The watch targets and the phone's WatchLink have no test target, and a field name that drifts
// leaves every watch on "Open Pane on iPhone" with nothing failing. So the Swift files are read
// as text: they must name every field of the snapshot the watch draws from.
const native = path.join(__dirname, '..', '..', '..');
const reader = readFileSync(path.join(native, 'targets', '_shared', 'WatchSnapshot.swift'), 'utf8');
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
    expect(quickAnswers({ ui: 'approve' })).toEqual([{ label: 'Deny', value: 'deny' }, { label: 'Approve', value: 'approve' }]);
  });

  it('are the two choices, the recommended first one last', () => {
    expect(quickAnswers({ ui: 'options', choices: [{ label: 'Merge' }, { label: 'Wait' }] })).toEqual([{ label: 'Wait', value: 'choice:Wait' }, { label: 'Merge', value: 'choice:Merge' }]);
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

  it('are every choice in the watch app, the first one first', () => {
    expect(oneTapAnswers({ ui: 'approve' })).toEqual([{ label: 'Approve', value: 'approve' }, { label: 'Deny', value: 'deny' }]);
    expect(oneTapAnswers({ ui: 'options', choices: [{ label: 'Redis' }, { label: 'In-memory' }, { label: 'Skip caching' }] }).map(answer => answer.label)).toEqual(['Redis', 'In-memory', 'Skip caching']);
    expect(oneTapAnswers({ ui: 'ask' })).toEqual([]);
    expect(oneTapAnswers({ ui: 'options', questions: [], choices: [{ label: 'A' }] })).toEqual([]);
  });

  it('each send back a value the phone turns into an answer', () => {
    const offered = [...quickAnswers({ ui: 'approve' }), ...quickAnswers({ ui: 'options', choices: [{ label: 'Merge' }, { label: 'Wait' }] })];
    for (const { value } of offered) expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value })).not.toBeNull();
  });
});
