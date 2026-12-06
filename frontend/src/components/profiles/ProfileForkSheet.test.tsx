import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProfilePlugin } from '../../../../shared/types/profileEditor';
import { ForkSheetContent } from './ProfileForkSheet';
import { canGoBack, managedByPlugin } from './profileFork';

function plugin(overrides: Partial<ProfilePlugin> = {}): ProfilePlugin {
  return {
    name: 'orchestra',
    version: '0.1.10',
    bundled: false,
    edited: false,
    files: ['plugin.yaml', 'agents/overseer.md'],
    profiles: [{ name: 'overseer', ref: 'orchestra/overseer', entry: 'agents/overseer.md', harness: 'claude', title: 'Overseer', tree: [] }],
    management: { managedBy: 'plugin', source: { repository: 'https://github.com/dcouple/orchestra.git', commit: 'cd3d468aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } },
    ...overrides,
  };
}

const noop = () => undefined;
/** The sheet's markup, without the comments React puts between adjacent text. */
const text = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element).replace(/<!-- -->/g, '');

describe('Fork to edit (T-164 P-14)', () => {
  it('reads someone else\'s plugin as read-only, and a fork or a changed greenfield as able to go back', () => {
    expect(managedByPlugin(plugin())).toBe(true);
    expect(canGoBack(plugin())).toBe(false);
    const forked = plugin({ management: { managedBy: 'me', source: { repository: 'https://github.com/dcouple/orchestra.git', commit: 'cd3d468' }, base: { version: '0.1.10', commit: 'cd3d468' } } });
    expect(managedByPlugin(forked)).toBe(false);
    expect(canGoBack(forked)).toBe(true);
    // Made in Pane: yours, with nowhere to go back to.
    expect(canGoBack(plugin({ management: { managedBy: 'me' } }))).toBe(false);
    // Pane's own plugin: by its record, or for a Pane that sent none, unedited is Pane's.
    expect(managedByPlugin(plugin({ name: 'greenfield', bundled: true, management: undefined }))).toBe(true);
    expect(canGoBack(plugin({ name: 'greenfield', bundled: true, edited: true, management: { managedBy: 'me' } }))).toBe(true);
  });

  it('the sheet names the owner, every profile that moves, and the Sessions that keep their version (R7)', () => {
    const two = plugin({ profiles: [...plugin().profiles, { name: 'pager', ref: 'orchestra/pager', entry: 'agents/pager.md', harness: 'codex', title: 'Pager', tree: [] }] });
    const markup = text(<ForkSheetContent plugin={two} sessions={1} busy={false} error={null} onCancel={noop} onFork={noop} />);
    expect(markup).toContain('Fork orchestra to edit it?');
    expect(markup).toContain('orchestra moves from Managed by dcouple to <strong class="font-semibold">Mine</strong>. The whole plugin moves, so Overseer and Pager come with it.');
    expect(markup).toContain('Propose changes opens a pull request to dcouple/orchestra.');
    expect(markup).toContain('1 Session uses Overseer and Pager. It keeps its version until you reload it.');
    expect(markup).not.toContain('profiles-fork-pending');
    expect(markup).not.toContain('Update, then fork</button>');
  });

  it('with a pending update, offers Update, then fork beside Fork', () => {
    const markup = text(<ForkSheetContent plugin={plugin()} sessions={0} busy={false} error={null} pendingUpdate={{ version: '0.1.12' }} onCancel={noop} onFork={noop} onUpdateThenFork={noop} />);
    expect(markup).toContain('The pending update (0.1.12) isn’t installed first. Want it? Update, then fork.');
    expect(markup).toContain('data-testid="profiles-fork-update-first"');
    expect(markup).toContain('data-testid="profiles-fork-confirm"');
    expect(markup).not.toContain('profiles-fork-sessions');
  });

  it('greenfield is managed by Greenfield, and its pull requests go to greenfield-inc/agent-farm', () => {
    const greenfield = plugin({ name: 'greenfield', bundled: true, management: { managedBy: 'plugin' } });
    const markup = text(<ForkSheetContent plugin={greenfield} sessions={0} busy={false} error="Pane couldn't fork greenfield." onCancel={noop} onFork={noop} />);
    expect(markup).toContain('greenfield moves from Managed by Greenfield');
    expect(markup).toContain('greenfield-inc/agent-farm');
    expect(markup).toContain('role="alert"');
  });
});
