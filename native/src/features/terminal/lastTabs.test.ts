import { beforeEach, expect, it } from 'vitest';

import { createLastTabs, type LastTabs } from './lastTabs';

let files: Map<string, string>;
const store = {
  read: (name: string) => files.get(name) ?? null,
  write: (name: string, text: string) => void files.set(name, text),
  remove: (name: string) => void files.delete(name),
  list: () => [...files.keys()],
};

const MAC = 'Studio:https://studio.example:token-tail-1234';
const DEVBOX = 'Devbox:https://devbox.example:token-tail-5678';
const DEMO = 'pane-demo';
const alone = (left: string): LastTabs => ({ left, right: null, focus: 'left' });

beforeEach(() => { files = new Map(); });

/** The app, started on what the phone kept. */
function launch(computers = [MAC, DEVBOX]) {
  const tabs = createLastTabs(store, { saves: id => id !== DEMO });
  tabs.getState().restore(computers);
  return tabs.getState;
}

it('keeps the tabs each Session last showed, per computer, across a relaunch', () => {
  const first = launch();
  first().record(MAC, 's1', alone('chat'));
  first().record(MAC, 's1', { left: 'chat', right: 'page', focus: 'right' });
  first().record(DEVBOX, 's1', alone('terminal'));
  const next = launch();
  expect(next().last[MAC]).toEqual({ s1: { left: 'chat', right: 'page', focus: 'right' } });
  expect(next().last[DEVBOX]).toEqual({ s1: { left: 'terminal', right: null, focus: 'left' } });
});

it('keeps the 100 shown most recently, one shown again included', () => {
  const now = launch();
  for (let index = 0; index < 100; index += 1) now().record(MAC, `s-${index}`, alone('chat'));
  now().record(MAC, 's-0', alone('page'));
  now().record(MAC, 's-100', alone('chat'));
  const kept = launch()().last[MAC] ?? {};
  expect(Object.keys(kept)).toHaveLength(100);
  expect(kept['s-0']).toEqual({ left: 'page', right: null, focus: 'left' });
  expect(kept['s-1']).toBeUndefined();
});

it('forgets one Session, and a removed computer, and never saves the demo', () => {
  const now = launch([MAC, DEMO]);
  now().record(MAC, 's1', alone('page'));
  now().record(MAC, 's2', alone('page'));
  now().record(MAC, 's1', null);
  expect(Object.keys(launch([MAC, DEMO])().last[MAC] ?? {})).toEqual(['s2']);
  now().record(DEMO, 's1', alone('page'));
  now().forget(MAC);
  expect(files.size).toBe(0);
});

it('starts without what it can’t read', () => {
  launch()().record(MAC, 's1', alone('page'));
  const [name] = files.keys();
  files.set(name, '{"s1":{"left":3},"s2":{"left":"page","right":null,"focus":"left"}}');
  expect(launch()().last[MAC]).toEqual({ s2: { left: 'page', right: null, focus: 'left' } });
  files.set(name, 'not JSON');
  expect(launch()().last[MAC]).toEqual({});
});
