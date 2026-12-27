import { expect, it } from 'vitest';
import { cloudSession } from './host';

it('finds the projects of Panes that left a Session in its activity', () => {
  const projects = new Map([['here', { id: 1, path: '/code/shop', name: 'Shop' }], ['left', { id: 7, path: '/code/clinic', name: 'Clinic' }]]);
  const at = '2026-12-20T10:00:00.000Z';
  const past = cloudSession({
    id: 's', name: 'S', createdAt: at, internalSessionId: 'own', associations: [{ paneId: 'here', panelIds: [], attachedAt: at }],
    // The entry of its joining may be trimmed away.
    activity: [{ id: '1', kind: 'detached', message: '', at, source: 'user', paneId: 'left' }, { id: '2', kind: 'associated', message: '', at, source: 'user', paneId: 'here' }, { id: '3', kind: 'associated', message: '', at, source: 'user', paneId: 'unknown' }],
  }, id => projects.get(id)).past;
  expect(past?.map(project => project.name)).toEqual(['Clinic', 'Shop']);
});
