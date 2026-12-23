// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '../../../shared/validation/boundaryDecoder';
import { capture, initPostHog } from './posthog';

interface SentEvent { event: string; properties: JsonObject; $set?: JsonObject; $set_once?: JsonObject }

// PostHog's own library builds these events. It keeps the fetch it finds when it loads, so this one must be in
// place before the import above: nothing here reaches the network.
const sent = vi.hoisted(() => {
  const events: SentEvent[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    events.push(...[JSON.parse(init.body)].flat());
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
  window.happyDOM.setURL('file:///Users/ada/Pane.app/index.html');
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

describe('addresses in what PostHog sends', () => {
  it('leaves the page\'s address and the open Pane\'s name out of the page view and the sign-in event', async () => {
    const pageView = await sentBy(start, '$pageview');
    const identify = sent.find((event) => event.event === '$identify');

    expect(pageView?.properties).toMatchObject({ $lib: 'web' });
    expect(identify).toMatchObject({ properties: { distinct_id: 'email:ada@example.com' }, $set: { github_username: 'ada' } });
    for (const part of ['/Users/ada', 'index.html', 'secret-', 'file:']) expect(JSON.stringify(sent)).not.toContain(part);
  });

  it.each([
    ['a private repository', 'https://github.com/secret-company/secret-repo/pull/12', 'secret-'],
    ['a page with a key after the ?', 'https://example.test/reset?key=secret-key#part', 'example.test'],
    ['a local file', 'file:///Users/ada/secret-repo/src/billing.ts', 'billing'],
    ['a file named from its folder', 'src/billing.ts', 'billing'],
    ['a Windows folder', 'C:\\Users\\Ada\\secret-repo\\', 'secret-'],
  ])('counts a click on a link to %s without its address', async (_name, href, part) => {
    const link = document.createElement('a');
    link.setAttribute('href', href);
    link.addEventListener('click', (event) => event.preventDefault());
    document.body.replaceChildren(link);

    const click = await sentBy(() => link.click(), '$autocapture');

    expect(click?.properties).toMatchObject({
      $event_type: 'click',
      $elements_chain: 'a:nth-child="1"nth-of-type="1";body:nth-child="2"nth-of-type="1"',
    });
    expect(JSON.stringify(click)).not.toContain(part);
  });

  it('drops a path from one of Pane\'s own events and keeps the rest', async () => {
    const opened = await sentBy(() => capture('app_opened', { is_first_launch: true, opened_from: '/Users/ada/secret-repo' }), 'app_opened');

    expect(opened?.properties).toMatchObject({ install_id: 'install_ada', is_first_launch: true });
    expect(opened?.properties).not.toHaveProperty('opened_from');
  });
});
