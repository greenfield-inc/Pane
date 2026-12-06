import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PluginProposal, PluginPullPreview, PluginUpstream } from '../../../../shared/types/pluginPull';
import type { ProfilePlugin } from '../../../../shared/types/profileEditor';
import { ProposeSheetContent, PullSheetContent, UpstreamCardContent } from './ProfilePullSheet';
import { canPropose, diffLines, isResolved, openConflicts, resolvedText, upstreamLine, withChosenFiles } from './profilePull';

const noop = () => undefined;
const text = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element).replace(/<!-- -->/g, '');

function plugin(overrides: Partial<ProfilePlugin> = {}): ProfilePlugin {
  return {
    name: 'support',
    version: '0.1.0',
    bundled: false,
    edited: false,
    files: ['plugin.yaml'],
    profiles: [],
    management: { managedBy: 'me', source: { repository: 'https://github.com/greenfield-inc/skills.git', commit: '31eeb54' }, base: { version: '0.1.0', commit: '31eeb54' } },
    ...overrides,
  };
}

const upstream = (overrides: Partial<PluginUpstream> = {}): PluginUpstream => ({
  plugin: 'support', kind: 'repository', source: 'greenfield-inc/skills', from: '31eeb54', to: 'a9e41c0', changes: 3, matches: false, checkedAt: 0, ...overrides,
});

const preview: PluginPullPreview = {
  plugin: 'support',
  kind: 'repository',
  source: 'greenfield-inc/skills',
  from: '31eeb54',
  to: 'a9e41c0',
  target: 'a9e41c0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  changes: 3,
  yours: 4,
  files: [
    { path: 'profiles/support.yaml', status: 'conflict', diff: '', conflict: { mine: 'tone: warm\n', source: 'tone: brisk\n', merged: '<<<<<<< yours\ntone: warm\n=======\ntone: brisk\n>>>>>>> source\n', both: 'tone: warm\ntone: brisk\n', binary: false } },
    { path: 'profiles/writer.yaml', status: 'clean', diff: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n name: writer\n-description: old\n+description: new\n' },
    { path: 'references/sql-style.md', status: 'added', diff: '' },
  ],
};

describe('Pull from source and Propose changes (T-164 P-14, R9, R10)', () => {
  it('proposes from a GitHub source or greenfield, never from a plugin made in Pane or someone else\'s', () => {
    expect(canPropose(plugin())).toBe(true);
    expect(canPropose(plugin({ name: 'greenfield', bundled: true, management: { managedBy: 'me' } }))).toBe(true);
    expect(canPropose(plugin({ management: { managedBy: 'me' } }))).toBe(false);
    expect(canPropose(plugin({ management: { managedBy: 'me', source: { repository: '/Users/me/plugins/support', commit: 'x' } } }))).toBe(false);
    expect(canPropose(plugin({ management: { managedBy: 'plugin', source: { repository: 'https://github.com/greenfield-inc/skills.git', commit: 'x' } } }))).toBe(false);
  });

  it('the card says N new changes with Review changes, Undo pull after a pull, and Go back once your copy matches (state 7)', () => {
    const changes = text(<UpstreamCardContent plugin="support" unsaved={0} upstream={{ state: 'ready', value: upstream() }} undoing={false} onReview={noop} onGoBack={noop} onUndo={noop} onRetry={noop} />);
    expect(changes).toContain('3 new changes in greenfield-inc/skills');
    expect(changes).toContain('Nothing changes until you pull them in.');
    expect(changes).toContain('Review changes');
    const pulled = text(<UpstreamCardContent plugin="support" unsaved={0} upstream={{ state: 'ready', value: upstream({ changes: 0, lastPull: { changes: 3, at: 1 } }) }} undoing={false} onReview={noop} onGoBack={noop} onUndo={noop} onRetry={noop} />);
    expect(pulled).toContain('Pulled 3 changes from greenfield-inc/skills.');
    expect(pulled).toContain('Undo pull');
    const matches = text(<UpstreamCardContent plugin="support" unsaved={0} upstream={{ state: 'ready', value: upstream({ changes: 0, matches: true }) }} undoing={false} onReview={noop} onGoBack={noop} onUndo={noop} onRetry={noop} />);
    expect(matches).toContain('Your copy matches greenfield-inc/skills now.');
    expect(matches).toContain('data-testid="profiles-upstream-go-back"');
    // Nothing new and something of yours: nothing to say.
    expect(text(<UpstreamCardContent plugin="support" unsaved={0} upstream={{ state: 'ready', value: upstream({ changes: 0 }) }} undoing={false} onReview={noop} onGoBack={noop} onUndo={noop} onRetry={noop} />)).toBe('');
    expect(upstreamLine(upstream({ kind: 'bundle', source: 'Pane', to: '0.1.3', changes: 1 }))).toBe('1 new change in Pane’s greenfield 0.1.3');
    const failed = text(<UpstreamCardContent plugin="support" unsaved={0} upstream={{ state: 'error', error: 'offline' }} undoing={false} onReview={noop} onGoBack={noop} onUndo={noop} onRetry={noop} />);
    expect(failed).toContain('Couldn’t check the source: offline');
  });

  it('new changes after an undoable pull still lead, with Undo pull beside them; a match after a pull offers Go back and Undo (review 6209439263)', () => {
    const card = (value: PluginUpstream, unsaved = 0) => text(<UpstreamCardContent plugin="support" unsaved={unsaved} upstream={{ state: 'ready', value }} undoing={false} onReview={noop} onGoBack={noop} onUndo={noop} onRetry={noop} />);
    const newer = card(upstream({ changes: 2, lastPull: { changes: 3, at: 1 } }));
    expect(newer).toContain('data-kind="changes"');
    expect(newer).toContain('2 new changes in greenfield-inc/skills');
    expect(newer).toContain('data-testid="profiles-review-changes"');
    expect(newer).toContain('data-testid="profiles-undo-pull"');
    expect(newer).toContain('You can still undo your last pull (3 changes).');
    const matched = card(upstream({ changes: 0, matches: true, lastPull: { changes: 3, at: 1 } }));
    expect(matched).toContain('data-kind="matches"');
    expect(matched).toContain('data-testid="profiles-upstream-go-back"');
    expect(matched).toContain('data-testid="profiles-undo-pull"');
  });

  it('Undo pull waits for unsaved edits, as Pull does (review 6209439263)', () => {
    const blocked = text(<UpstreamCardContent plugin="support" unsaved={1} upstream={{ state: 'ready', value: upstream({ changes: 0, lastPull: { changes: 3, at: 1 } }) }} undoing={false} onReview={noop} onGoBack={noop} onUndo={noop} onRetry={noop} />);
    expect(blocked).toMatch(/<button[^>]*data-testid="profiles-undo-pull"[^>]*disabled=""|<button[^>]*disabled=""[^>]*data-testid="profiles-undo-pull"/);
    expect(blocked).toContain('Save or discard your unsaved edit in support first.');
  });

  it('the proposal\'s default title and description name only the files still chosen; yours stay (review 6209439263)', () => {
    const proposal: PluginProposal = {
      plugin: 'support', repository: 'greenfield-inc/skills', path: '', signedIn: true, title: 'support: update 2 files', body: 'Changes to support made in Pane.\n\n- profiles/support.yaml (+3 −1)\n- references/tone.md (new, +41 −0)',
      files: [{ path: 'profiles/support.yaml', added: 3, removed: 1, status: 'modified' }, { path: 'references/tone.md', added: 41, removed: 0, status: 'added' }],
    };
    const all = new Set(['profiles/support.yaml', 'references/tone.md']);
    const one = new Set(['profiles/support.yaml']);
    const next = withChosenFiles(proposal, all, one, { title: proposal.title, body: proposal.body });
    expect(next.title).toBe('support: update profiles/support.yaml');
    expect(next.body).toBe('Changes to support made in Pane.\n\n- profiles/support.yaml (+3 −1)');
    expect(next.body).not.toContain('references/tone.md');
    const yours = withChosenFiles(proposal, all, one, { title: 'Warmer support tone', body: 'Why: tickets read as curt.' });
    expect(yours).toEqual({ title: 'Warmer support tone', body: 'Why: tickets read as curt.' });
  });

  it('the pull sheet lists each file\'s status and keeps Pull off until the conflict has a choice (R9)', () => {
    const open = text(<PullSheetContent plugin="support" preview={preview} error={null} busy={false} unsaved={0} selected={0} resolutions={{}} onSelect={noop} onResolve={noop} onCancel={noop} onPull={noop} />);
    expect(open).toContain('support: pull 3 changes from greenfield-inc/skills');
    expect(open).toContain('You both changed it');
    expect(open).toContain('Merges cleanly');
    expect(open).toContain('New file');
    expect(open).toContain('1 file needs you before you can pull.');
    expect(open).toMatch(/<button[^>]*disabled=""[^>]*data-testid="profiles-pull-confirm"/);
    for (const label of ['Keep mine', 'Take source', 'Keep both', 'Edit result']) expect(open).toContain(label);

    const resolved = text(<PullSheetContent plugin="support" preview={preview} error={null} busy={false} unsaved={0} selected={0} resolutions={{ 'profiles/support.yaml': { path: 'profiles/support.yaml', choice: 'both' } }} onSelect={noop} onResolve={noop} onCancel={noop} onPull={noop} />);
    expect(resolved).toContain('You both changed it · resolved');
    expect(resolved).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="profiles-pull-confirm"/);
    expect(resolved).toContain('tone: warm\ntone: brisk');

    const unsaved = text(<PullSheetContent plugin="support" preview={preview} error={null} busy={false} unsaved={1} selected={1} resolutions={{ 'profiles/support.yaml': { path: 'profiles/support.yaml', choice: 'mine' } }} onSelect={noop} onResolve={noop} onCancel={noop} onPull={noop} />);
    expect(unsaved).toContain('Save or discard your unsaved edit in support first.');
    expect(unsaved).toContain('+description: new');
  });

  it('an edited result counts only once its conflict markers are gone', () => {
    const conflict = preview.files[0];
    expect(isResolved({ path: conflict.path, choice: 'edit', content: conflict.conflict?.merged })).toBe(false);
    expect(isResolved({ path: conflict.path, choice: 'edit', content: 'tone: warm and brisk\n' })).toBe(true);
    expect(openConflicts(preview, {}).map(file => file.path)).toEqual(['profiles/support.yaml']);
    expect(resolvedText(conflict, { path: conflict.path, choice: 'source' })).toBe('tone: brisk\n');
    expect(diffLines(preview.files[1].diff).map(line => line.kind)).toEqual(['hunk', 'context', 'remove', 'add']);
  });

  it('the propose sheet is prefilled, counts the chosen files, and says what happens signed in or out (R10)', () => {
    const proposal: PluginProposal = {
      plugin: 'support', repository: 'greenfield-inc/skills', path: 'plugins/support', signedIn: true, account: 'tyler', title: 'support: update 2 files', body: 'Changes',
      files: [{ path: 'profiles/support.yaml', added: 3, removed: 1, status: 'modified' }, { path: 'references/tone.md', added: 41, removed: 0, status: 'added' }],
    };
    const signedIn = text(<ProposeSheetContent proposal={proposal} title={proposal.title} body={proposal.body} chosen={new Set(['profiles/support.yaml'])} error={null} busy={false} result={null} onTitle={noop} onBody={noop} onToggle={noop} onCancel={noop} onPropose={noop} onOpen={noop} />);
    expect(signedIn).toContain('Propose your changes to greenfield-inc/skills');
    expect(signedIn).toContain('Files · 1 of 2');
    expect(signedIn).toContain('Signed in to GitHub as tyler');
    expect(signedIn).toContain('under plugins/support/');
    expect(signedIn).toContain('Open pull request');
    const signedOut = text(<ProposeSheetContent proposal={{ ...proposal, signedIn: false, account: undefined }} title={proposal.title} body="" chosen={new Set()} error={null} busy={false} result={null} onTitle={noop} onBody={noop} onToggle={noop} onCancel={noop} onPropose={noop} onOpen={noop} />);
    expect(signedOut).toContain('Not signed in to GitHub');
    expect(signedOut).toContain('Save patch');
    expect(signedOut).toMatch(/<button[^>]*data-testid="profiles-propose-confirm"[^>]*disabled=""|disabled=""[^>]*data-testid="profiles-propose-confirm"/);
    const opened = text(<ProposeSheetContent proposal={proposal} title="" body="" chosen={new Set()} error={null} busy={false} result={{ kind: 'pull-request', url: 'https://github.com/greenfield-inc/skills/pull/9', branch: 'pane/support-1' }} onTitle={noop} onBody={noop} onToggle={noop} onCancel={noop} onPropose={noop} onOpen={noop} />);
    expect(opened).toContain('Pull request opened');
    expect(opened).toContain('pane/support-1');
  });
});
