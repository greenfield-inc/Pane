// @vitest-environment happy-dom
// @vitest-environment-options {"url":"file:///Users/ada/Pane.app/index.html"}
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '../../../shared/validation/boundaryDecoder';
import { capture, initPostHog } from './posthog';

interface SentEvent { event: string; properties: JsonObject; $set?: JsonObject; $set_once?: JsonObject }

// PostHog's own library builds these events. It keeps the fetch it finds when it loads, so this one must be in
// place before the import above: nothing here reaches the network.
const sent = vi.hoisted(() => {
  const events: SentEvent[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: Blob }) => {
    events.push(...[JSON.parse(gunzipSync(await init.body.arrayBuffer()).toString())].flat());
    return new Response('{}');
  });
  return events;
});

/** What the action makes PostHog send, once its queue has been emptied. */
async function sentBy(action: () => void, name: string): Promise<SentEvent | undefined> {
  sent.length = 0;
  action();
  await vi.advanceTimersByTimeAsync(5_000);
  return sent.find((event) => event.event === name);
}

const start = () => initPostHog({
  enabled: true,
  identity: { distinctId: 'email:ada@example.com', identitySource: 'email', installId: 'install_ada', githubUsername: 'ada' },
});

beforeAll(() => {
  vi.useFakeTimers();
  // The SDK drops every event of a page that says a program drives it, as happy-dom's does.
  Object.defineProperty(navigator, 'webdriver', { configurable: true, value: false });
  document.title = 'secret-project · secret-pane';
});

afterAll(() => {
  Reflect.deleteProperty(navigator, 'webdriver');
  document.body.replaceChildren();
  document.title = '';
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what a launch sends', () => {
  it('sends who the person is and that Pane opened: no address, no Pane name, none of the SDK\'s own events', async () => {
    await sentBy(() => {
      start();
      capture('app_opened', { is_first_launch: true });
      const button = document.createElement('button');
      document.body.append(button);
      // Three quick clicks in one place are what the SDK reports as a rage click.
      for (let i = 0; i < 3; i++) button.click();
    }, 'app_opened');

    expect(sent.map((event) => event.event).sort()).toEqual(['$identify', 'app_opened']);
    expect(sent.find((event) => event.event === '$identify')).toMatchObject({
      properties: { distinct_id: 'email:ada@example.com' }, $set: { github_username: 'ada' },
    });
    for (const part of ['/Users/ada', 'index.html', 'secret-', 'file:']) expect(JSON.stringify(sent)).not.toContain(part);
  });
});

describe('addresses in what PostHog sends', () => {
  it('still says who an event is about when their git name is an address', async () => {
    const distinctId = 'git_name:https://github.com/ada';
    // Someone PostHog already knows gets a $set event, where a new person gets $identify.
    const known = await sentBy(() => initPostHog({
      enabled: true, identity: { distinctId, identitySource: 'git_name', installId: 'install_ada', gitUserName: 'https://github.com/ada' },
    }), '$set');
    const opened = await sentBy(() => capture('app_opened', { is_first_launch: true }), 'app_opened');

    expect(known?.properties).toMatchObject({ distinct_id: distinctId, $set: { git_user_name: 'https://github.com/ada' } });
    expect(opened?.properties).toMatchObject({ distinct_id: distinctId });
  });

  it('drops a path from one of Pane\'s own events, as a value and as a name, and keeps the rest', async () => {
    const properties = { is_first_launch: true, opened_from: '/Users/ada/secret-repo', counts: { 'file:///Users/ada/secret-repo': 1, all: 2 } };
    const opened = await sentBy(() => capture('app_opened', properties), 'app_opened');

    expect(opened?.properties).toMatchObject({ install_id: 'install_ada', is_first_launch: true, counts: { all: 2 } });
    expect(JSON.stringify(opened)).not.toContain('secret-');
  });
});
