import { describe, expect, it } from 'vitest';
import type { PanelGroupNode, SessionPanelLayout } from '../../../shared/types/panels';
import { sessionAgentTabShown } from './sessionReplyVisible';

const group = (id: string, panelIds: string[], activePanelId: string | null): PanelGroupNode => ({ type: 'group', id, panelIds, activePanelId });
const single = (active: string): SessionPanelLayout => ({ version: 1, root: group('g1', ['agent', 'overview', 'todos'], active) });
const split = (left: string, right: string, zoomedGroupId?: string): SessionPanelLayout => ({
  version: 1,
  root: { type: 'split', id: 's1', direction: 'row', sizes: [50, 50], children: [group('g1', ['agent', 'overview'], left), group('g2', ['browser'], right)] },
  zoomedGroupId,
});

describe('sessionAgentTabShown (review #1764 F-1)', () => {
  it('is true only while the agent tab is the active tab', () => {
    expect(sessionAgentTabShown(single('agent'), ['agent'])).toBe(true);
    expect(sessionAgentTabShown(single('overview'), ['agent'])).toBe(false);
    expect(sessionAgentTabShown(single('todos'), ['agent'])).toBe(false);
  });

  it('counts any of the Session agent tabs', () => {
    expect(sessionAgentTabShown(single('agent'), ['other', 'agent'])).toBe(true);
  });

  it('shows nothing before the layout loads', () => {
    expect(sessionAgentTabShown(undefined, ['agent'])).toBe(false);
  });

  it('reads every group of a split, but only the maximized group while one is', () => {
    expect(sessionAgentTabShown(split('agent', 'browser'), ['agent'])).toBe(true);
    expect(sessionAgentTabShown(split('overview', 'browser'), ['agent'])).toBe(false);
    expect(sessionAgentTabShown(split('agent', 'browser', 'g2'), ['agent'])).toBe(false);
    expect(sessionAgentTabShown(split('agent', 'browser', 'g1'), ['agent'])).toBe(true);
  });
});
