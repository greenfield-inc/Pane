import { describe, expect, it } from 'vitest';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { isComputerPush, isPushForPane, opensInGitHubApp, linkHref, openHref, openRoute, parseIncomingLink, placeHref, parseNotifyPush, parsePushTarget, resolveOpenTarget } from './links';

const work: RemotePaneConnectionProfile = { id: 'Work Mac:http://127.0.0.1:42157:abcd1234', label: 'Work Mac', baseUrl: 'http://127.0.0.1:42157', token: 't', transport: 'http+sse' };
const home: RemotePaneConnectionProfile = { id: 'Home:https://home.tail.ts.net:efgh5678', label: 'Home', baseUrl: 'https://home.tail.ts.net', token: 't', transport: 'http+sse' };

describe('parsePushTarget', () => {
  // Shape of an APNs alert sent by main/src/daemon/mobilePushSender.ts. The
  // routing keys sit beside `aps`, so expo-notifications only exposes them in
  // trigger.payload (content.data is userInfo.body, which Pane never sends).
  it('reads the routing keys of an iOS remote notification', () => {
    const request = {
      content: { title: 'Pane needs attention', data: null },
      trigger: {
        type: 'push',
        payload: {
          eventId: 'pane:s1:p1:needs-input:3', hostProfileId: work.id, paneId: 's1', panelId: 'p1',
          aps: { alert: { title: 'Pane needs attention', body: 'Open Pane to continue.' }, sound: 'default' },
        },
      },
    };
    expect(parsePushTarget(request)).toEqual({ host: work.id, paneId: 's1', panelId: 'p1' });
  });

  it('reads the data of an Android FCM notification', () => {
    const request = {
      content: { title: 'Pane finished a turn', data: {} },
      trigger: { type: 'push', remoteMessage: { data: { eventId: 'e', hostProfileId: home.id, paneId: 's2', panelId: 'p2' } } },
    };
    expect(parsePushTarget(request)).toEqual({ host: home.id, paneId: 's2', panelId: 'p2' });
  });

  it('falls back to content.data', () => {
    const request = { content: { data: { eventId: 'e', hostProfileId: home.id, paneId: 's2' } }, trigger: null };
    expect(parsePushTarget(request)).toEqual({ host: home.id, paneId: 's2' });
  });

  it('ignores notifications that are not from a Pane host', () => {
    expect(parsePushTarget({ content: { data: { url: 'https://example.com' } }, trigger: { type: 'push', payload: { aps: {} } } })).toBeNull();
    expect(parsePushTarget({ content: { data: { hostProfileId: 42 } }, trigger: null })).toBeNull();
    expect(parsePushTarget(null)).toBeNull();
  });

  it('carries a Notify question id and its Session workspace Pane so the tap opens its approval screen', () => {
    const request = {
      content: { title: 'api-fix', data: null },
      trigger: { type: 'push', payload: { eventId: 'notify:q1:ask:1', hostProfileId: work.id, notifyId: 'q1', paneId: 's1', sessionPaneId: 's1', panelId: 'p1', notifyUi: 'approve', aps: {} } },
    };
    expect(parsePushTarget(request)).toEqual({ host: work.id, notifyId: 'q1', sessionPaneId: 's1', paneId: 's1', panelId: 'p1' });
  });

  it('opens the host when the notification names no pane', () => {
    expect(parsePushTarget({ content: { data: { hostProfileId: work.id } }, trigger: null })).toEqual({ host: work.id });
  });
});

describe('parseNotifyPush', () => {
  it('reads an iPhone options alert with its choice labels', () => {
    const request = {
      content: { title: 'api-fix', body: 'api-fix has a question', data: null, categoryIdentifier: 'pane.notify.options' },
      trigger: {
        type: 'push',
        payload: {
          eventId: 'notify:q1:ask:1', hostProfileId: work.id, notifyId: 'q1', paneId: 's1', sessionPaneId: 's1', panelId: 'p1',
          notifyUi: 'options', notifyChoices: ['Ship it', 'Wait'],
          aps: { alert: { title: 'api-fix', body: 'api-fix has a question' }, sound: 'default', 'thread-id': 's1', category: 'pane.notify.options', 'mutable-content': 1 },
        },
      },
    };
    expect(parseNotifyPush(request)).toEqual({
      host: work.id, notifyId: 'q1', eventId: 'notify:q1:ask:1', paneId: 's1', sessionPaneId: 's1', panelId: 'p1', ui: 'options', choices: ['Ship it', 'Wait'], clear: false,
    });
  });

  it('reads an Android data-only message from the background task', () => {
    const payload = {
      notification: null,
      data: {
        eventId: 'notify:q2:ask:1', hostProfileId: home.id, notifyId: 'q2', notifyUi: 'options', notifyTitle: 'docs', notifyBody: 'docs has a question',
        notifyTag: 'abc123', notifyChoices: '["Yes","No","Later"]',
      },
    };
    expect(parseNotifyPush(payload)).toEqual({
      host: home.id, notifyId: 'q2', eventId: 'notify:q2:ask:1', ui: 'options', choices: ['Yes', 'No', 'Later'], title: 'docs', body: 'docs has a question', tag: 'abc123', clear: false,
    });
  });

  it('reads the version an alert was raised for from the end of its event id, or as the alert Android drew kept it', () => {
    const push = (data: Record<string, unknown>) => parseNotifyPush({ data: { hostProfileId: work.id, notifyId: 'q1', ...data } });
    expect(push({ eventId: 'notify:q1:ask:1:v3' })?.version).toBe(3);
    expect(push({ notifyVersion: '2' })?.version).toBe(2);
    // A computer from before versions were sent, and anything that is not a whole version.
    expect(push({ eventId: 'notify:q1:ask:1' })).not.toHaveProperty('version');
    expect(push({ eventId: 'notify:q1:clear' })).not.toHaveProperty('version');
    expect(push({ eventId: 'notify:ask:2:v9:ask:1' })).not.toHaveProperty('version');
    expect(push({ notifyVersion: 'two' })).not.toHaveProperty('version');
    expect(push({ notifyVersion: '0' })).not.toHaveProperty('version');
  });

  it('reads who asked from a desktop that sends it (S-6)', () => {
    const data = { hostProfileId: home.id, notifyId: 'q2', notifyUi: 'approve', notifyTitle: 'Run migration 0042?', notifySubtitle: 'rate-limit-retries', notifyBody: 'Adds one column.' };
    expect(parseNotifyPush({ data })).toMatchObject({ title: 'Run migration 0042?', subtitle: 'rate-limit-retries', body: 'Adds one column.' });
  });

  it('reads both platforms\' silent clear', () => {
    const ios = { data: { eventId: 'notify:q1:clear', hostProfileId: work.id, notifyId: 'q1', notifyClear: true, dataString: null }, aps: { 'content-available': 1 } };
    const android = { data: { eventId: 'notify:q2:clear', hostProfileId: home.id, notifyId: 'q2', notifyClear: '1', notifyTag: 'abc123' } };
    expect(parseNotifyPush(ios)).toMatchObject({ notifyId: 'q1', clear: true });
    expect(parseNotifyPush(android)).toMatchObject({ notifyId: 'q2', clear: true, tag: 'abc123' });
  });

  it('knows a computer\'s push from any other, in a request and in a background task\'s payload', () => {
    expect(isComputerPush({ data: { eventId: 'widgets:1', hostProfileId: work.id }, aps: { 'content-available': 1 } })).toBe(true);
    expect(isComputerPush({ trigger: { payload: { hostProfileId: work.id, paneId: 'p1' } }, content: {} })).toBe(true);
    expect(isComputerPush({ data: { campaign: 'spring' } })).toBe(false);
    expect(isComputerPush(null)).toBe(false);
  });

  it('reads the alert behind a button press', () => {
    const response = {
      actionIdentifier: 'pane.notify.approve',
      notification: { request: { content: { data: null }, trigger: { type: 'push', payload: { hostProfileId: work.id, notifyId: 'q3', notifyUi: 'approve', aps: {} } } } },
    };
    expect(parseNotifyPush(response)).toEqual({ host: work.id, notifyId: 'q3', ui: 'approve', choices: [], clear: false });
  });

  it('reads an Android button press from the background task, whose data arrives as a JSON string', () => {
    const response = {
      actionIdentifier: 'choice.1',
      notification: { request: { identifier: 'q4', content: {
        title: 'Which table?',
        dataString: `{"hostProfileId":"${work.id}","notifyId":"q4","notifyUi":"options","notifyChoices":["users","orders"],"paneId":"s1"}`,
      } } },
    };
    expect(parseNotifyPush(response)).toEqual({ host: work.id, notifyId: 'q4', ui: 'options', choices: ['users', 'orders'], paneId: 's1', clear: false });
    expect(parsePushTarget(response.notification.request)).toEqual({ host: work.id, notifyId: 'q4', paneId: 's1' });
    expect(parseNotifyPush({ actionIdentifier: 'approve', userText: 'x', notification: { request: { identifier: 'q5', content: { dataString: '{oops' } } } })).toBeNull();
  });

  it('ignores alerts that are not Notify questions', () => {
    expect(parseNotifyPush({ content: { data: { hostProfileId: work.id, paneId: 's1' } }, trigger: null })).toBeNull();
    expect(parseNotifyPush({ data: { notifyId: 'q1' } })).toBeNull();
  });

  it('drops a malformed choice list instead of throwing', () => {
    expect(parseNotifyPush({ data: { hostProfileId: work.id, notifyId: 'q1', notifyChoices: '[oops' } })?.choices).toEqual([]);
  });
});

describe('isPushForPane', () => {
  const worker = { trigger: { type: 'push', payload: { hostProfileId: work.id, paneId: 'worker', sessionPaneId: 'session', aps: {} } } };

  it('matches an alert to its own Pane and to the Session it stacks under', () => {
    expect(isPushForPane(worker, 'worker')).toBe(true);
    expect(isPushForPane(worker, 'session')).toBe(true);
    expect(isPushForPane(worker, 'other')).toBe(false);
  });

  it('ignores notifications that are not from a Pane host', () => {
    expect(isPushForPane({ content: { data: { paneId: 'worker' } }, trigger: null }, 'worker')).toBe(false);
  });
});

describe('parseIncomingLink', () => {
  it('opens a pane on a named host', () => {
    expect(parseIncomingLink('pane://pane/s1?host=https%3A%2F%2Fhome.tail.ts.net&panel=p1'))
      .toEqual({ type: 'open', target: { host: 'https://home.tail.ts.net', paneId: 's1', panelId: 'p1' } });
  });

  it('leaves a pane link without a host to the router', () => {
    expect(parseIncomingLink('pane://pane/s1')).toEqual({ type: 'route' });
    expect(parseIncomingLink('/pane/s1')).toEqual({ type: 'route' });
  });

  it('leaves a malformed pane link to the router instead of throwing', () => {
    expect(parseIncomingLink('pane://pane/%E0?host=x')).toEqual({ type: 'route' });
  });

  it('opens Settings › Glasses from the Wearables QR code and the landing page', () => {
    expect(parseIncomingLink('https://runpane.net/glasses')).toEqual({ type: 'glasses' });
    expect(parseIncomingLink('pane://glasses')).toEqual({ type: 'glasses' });
    expect(parseIncomingLink('https://runpane.net/glassesfoo')).toEqual({ type: 'route' });
  });

  it('opens an approval on its own screen, on the computer it names', () => {
    expect(parseIncomingLink('pane://approval/q-1?host=devbox')).toEqual({ type: 'open', target: { host: 'devbox', notifyId: 'q-1' } });
    expect(parseIncomingLink('pane://approval/q-1')).toEqual({ type: 'route' });
  });

  it('opens Home on one computer', () => {
    expect(parseIncomingLink('pane://machine/Work%20Mac%3Ahttp%3A%2F%2F127.0.0.1')).toEqual({ type: 'open', target: { host: 'Work Mac:http://127.0.0.1', only: true } });
    expect(parseIncomingLink('pane://machine/')).toEqual({ type: 'route' });
  });

  it('opens Home, on one of its four counts when the link names it', () => {
    expect(parseIncomingLink('pane://home')).toEqual({ type: 'home' });
    expect(parseIncomingLink('pane://home?tile=needs')).toEqual({ type: 'home', tile: 'needs' });
    expect(parseIncomingLink('pane://home?tile=pinned')).toEqual({ type: 'home', tile: 'pinned' });
    expect(parseIncomingLink('pane://home?tile=everything')).toEqual({ type: 'home' });
    expect(parseIncomingLink('pane://home/elsewhere')).toEqual({ type: 'route' });
  });

  it('opens All panes from a widget on a build from before Pinned replaced Ready', () => {
    expect(parseIncomingLink('pane://home?tile=ready')).toEqual({ type: 'home', tile: 'all' });
  });

  it('opens the Recent list', () => {
    expect(parseIncomingLink('pane://recent')).toEqual({ type: 'recent' });
  });

  it('opens New Session, on the computer the link names', () => {
    expect(parseIncomingLink('pane://new?host=studio-mac')).toEqual({ type: 'new', host: 'studio-mac' });
    expect(parseIncomingLink('pane://new?host=a%20b')).toEqual({ type: 'new', host: 'a b' });
    expect(parseIncomingLink('pane://new')).toEqual({ type: 'new' });
    expect(parseIncomingLink('pane://new/thing')).toEqual({ type: 'route' });
  });

  it('leaves other links alone', () => {
    expect(parseIncomingLink('pane-remote://eyJhIjoxfQ')).toEqual({ type: 'route' });
    expect(parseIncomingLink('pane://settings')).toEqual({ type: 'route' });
    expect(parseIncomingLink('exp+pane://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8143')).toEqual({ type: 'route' });
  });
});

describe('resolveOpenTarget', () => {
  const hosts = { profiles: [work, home], activeId: work.id };

  it('opens a pane on the active host in place', () => {
    expect(resolveOpenTarget({ host: work.id, paneId: 's1' }, hosts)).toEqual({ type: 'open', hostId: work.id, switchHost: false, paneId: 's1' });
  });

  it('switches to the saved host the target names, by profile id or URL', () => {
    expect(resolveOpenTarget({ host: home.id, paneId: 's2', panelId: 'p2' }, hosts))
      .toEqual({ type: 'open', hostId: home.id, switchHost: true, paneId: 's2', panelId: 'p2' });
    expect(resolveOpenTarget({ host: 'https://home.tail.ts.net/', paneId: 's2' }, hosts))
      .toEqual({ type: 'open', hostId: home.id, switchHost: true, paneId: 's2' });
  });

  it('keeps the Notify question the target names', () => {
    expect(resolveOpenTarget({ host: work.id, notifyId: 'q1', paneId: 's1' }, hosts)).toEqual({ type: 'open', hostId: work.id, switchHost: false, notifyId: 'q1', paneId: 's1' });
  });

  it('never connects to a host this phone has not paired with', () => {
    expect(resolveOpenTarget({ host: 'Other:https://evil.example:zzzz', paneId: 's1' }, hosts)).toEqual({ type: 'unknown-host' });
    expect(resolveOpenTarget({ host: work.id, paneId: 's1' }, { profiles: [], activeId: null })).toEqual({ type: 'unknown-host' });
  });
});

describe('openHref', () => {
  it('encodes a profile id, which holds a label and a URL', () => {
    expect(openHref({ host: work.id, paneId: 's1', panelId: 'p1' }))
      .toBe('/open?host=Work%20Mac%3Ahttp%3A%2F%2F127.0.0.1%3A42157%3Aabcd1234&paneId=s1&panelId=p1');
    expect(openHref({ host: home.id })).toBe('/open?host=Home%3Ahttps%3A%2F%2Fhome.tail.ts.net%3Aefgh5678');
    expect(openHref({ host: home.id, notifyId: 'q1' })).toBe('/open?host=Home%3Ahttps%3A%2F%2Fhome.tail.ts.net%3Aefgh5678&notifyId=q1');
  });
});

describe('a push tap', () => {
  it('opens a Notify alert\'s approval screen with the Session workspace Pane it carries', () => {
    const tap = { trigger: { type: 'push', payload: { hostProfileId: work.id, notifyId: 'q1', paneId: 'worker', sessionPaneId: 'session-ws', panelId: 'p1', aps: {} } } };
    const target = parsePushTarget(tap);
    expect(target).toEqual({ host: work.id, notifyId: 'q1', sessionPaneId: 'session-ws', paneId: 'worker', panelId: 'p1' });
    expect(openHref(target!)).toBe(`/open?host=${encodeURIComponent(work.id)}&paneId=worker&panelId=p1&notifyId=q1&sessionPaneId=session-ws`);
    expect(openRoute(target!)).toEqual({ pathname: '/approval/[notifyId]', params: { notifyId: 'q1', paneId: 'session-ws' } });
  });

  it('falls back to the asking Pane without a Session Pane, and opens Panes and Sessions as before', () => {
    expect(openRoute({ notifyId: 'q1', paneId: 'worker' })).toEqual({ pathname: '/approval/[notifyId]', params: { notifyId: 'q1', paneId: 'worker' } });
    expect(openRoute({ notifyId: 'q1' })).toEqual({ pathname: '/approval/[notifyId]', params: { notifyId: 'q1' } });
    expect(openRoute({ notifyId: 'q1', list: 'stale' })).toEqual({ pathname: '/approval/[notifyId]', params: { notifyId: 'q1', list: 'stale' } });
    expect(openRoute({ sessionId: 's1' })).toEqual({ pathname: '/session/[sessionId]', params: { sessionId: 's1' } });
    // An agent's alert on its Session's chat: the Session opens on that chat, not on the tab it last showed.
    expect(openRoute({ sessionId: 's1', paneId: 'p', panelId: 'chat' })).toEqual({ pathname: '/session/[sessionId]', params: { sessionId: 's1', panelId: 'chat' } });
    expect(openRoute({ paneId: 'p', panelId: 'x' })).toEqual({ pathname: '/pane/[paneId]', params: { paneId: 'p', panelId: 'x' } });
    expect(openRoute({})).toBeNull();
  });

  it('ignores a Session Pane on an alert that names no question (a Pane\'s attention alert)', () => {
    const tap = { trigger: { type: 'push', payload: { hostProfileId: work.id, paneId: 'worker', sessionPaneId: 'session-ws', aps: {} } } };
    expect(parsePushTarget(tap)).toEqual({ host: work.id, paneId: 'worker' });
  });
});

describe('placeHref', () => {
  it('routes Home and Recent links, carrying the count to select', () => {
    expect(placeHref({ type: 'home' })).toBe('/');
    expect(placeHref({ type: 'home', tile: 'working' })).toBe('/?tile=working');
    expect(placeHref({ type: 'recent' })).toBe('/?sheet=recent');
  });

  it('routes New Session links through Home, which opens the sheet with the computer', () => {
    expect(placeHref({ type: 'new', host: 'a b' })).toBe('/?sheet=new&host=a%20b');
    expect(placeHref({ type: 'new' })).toBe('/?sheet=new');
  });

  it('marks a computer link so Home shows that computer alone', () => {
    expect(openHref({ host: 'devbox', only: true })).toBe('/open?host=devbox&only=1');
  });
});

describe('linkHref', () => {
  it('turns every link a hold-menu item carries into the route it opens', () => {
    const href = (link: string) => linkHref(parseIncomingLink(link));
    expect(href('pane://home?tile=needs')).toBe('/?tile=needs');
    expect(href('pane://home')).toBe('/');
    expect(href('pane://approval/q%201?host=box')).toBe('/open?host=box&notifyId=q%201');
    expect(href('pane://pane/p1?host=box')).toBe('/open?host=box&paneId=p1');
    expect(href('pane://new?host=box')).toBe('/?sheet=new&host=box');
    expect(href('pane://glasses')).toBe('/settings/glasses');
  });

  it('opens the approval’s page from an old link to a question’s sheet, or Approvals when it names no question', () => {
    const href = (link: string) => linkHref(parseIncomingLink(link));
    expect(href('pane://notify/q%201?host=box')).toBe('/open?host=box&notifyId=q%201');
    expect(href('pane://notify/q%201')).toBe('/approval/q%201');
    expect(href('pane://pane/p1/notify?notifyId=q1')).toBe('/approval/q1');
    expect(href('pane://pane/p1/notify?notifyId=q1&host=box')).toBe('/open?host=box&notifyId=q1');
    expect(href('pane://pane/p1/notify')).toBe('/approvals');
    expect(href('pane://notify/')).toBe('/approvals');
    expect(href('pane://notify/%E0')).toBe('/approvals');
  });

  it('leaves a link it does not know to Expo Router', () => {
    expect(linkHref(parseIncomingLink('pane://somewhere-else'))).toBeNull();
  });
});

describe('opensInGitHubApp', () => {
  it('hands GitHub pages to the phone', () => {
    expect(opensInGitHubApp('https://github.com/greenfield-inc/Pane/pull/795')).toBe(true);
    expect(opensInGitHubApp('https://www.github.com/greenfield-inc/Pane')).toBe(true);
    expect(opensInGitHubApp('https://gist.github.com/someone/abc123')).toBe(true);
    expect(opensInGitHubApp('HTTP://GitHub.com')).toBe(true);
    expect(opensInGitHubApp('https://github.com?tab=repositories')).toBe(true);
    expect(opensInGitHubApp('https://github.com:443/a/b')).toBe(true);
  });

  it('keeps every other page in Pane', () => {
    expect(opensInGitHubApp('https://github.com.example.com/pull/1')).toBe(false);
    expect(opensInGitHubApp('https://notgithub.com/a')).toBe(false);
    expect(opensInGitHubApp('https://api.github.com/repos/a/b')).toBe(false);
    expect(opensInGitHubApp('https://example.com/?next=https://github.com/a')).toBe(false);
    expect(opensInGitHubApp('http://localhost:5173/')).toBe(false);
    expect(opensInGitHubApp('github.com/a/b')).toBe(false);
    // A login in front of the real host: the browser goes to example.com.
    expect(opensInGitHubApp('https://github.com:pw@example.com/a')).toBe(false);
    expect(opensInGitHubApp('https://github.com:443@example.com/a')).toBe(false);
  });
});
