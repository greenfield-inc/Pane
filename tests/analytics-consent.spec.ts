import { test, expect } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { gotoApp, installElectronApiMock } from './electronApiMock';

// The renderer's Content-Security-Policy only lets analytics reach the default host.
const POSTHOG_HOST = 'https://runpane.com/api/c';

type CapturedPostHogRequest = {
  url: string;
  body: Buffer;
};

type CapturedPostHogEvent = {
  event?: string;
  properties?: JsonObject;
  $set?: JsonObject;
};

type CapturedPostHogPayload = CapturedPostHogEvent[] | (CapturedPostHogEvent & { batch?: CapturedPostHogEvent[] });

// Remote config and feature flags are disabled; these requests would send stored identity.
function flagOrConfigRequests(requests: CapturedPostHogRequest[]): string[] {
  const hostPath = new URL(POSTHOG_HOST).pathname;
  return requests
    .map((request) => new URL(request.url).pathname.slice(hostPath.length))
    .filter((pathname) => /^\/(flags|decide)\b|^\/array\/[^/]+\/config/.test(pathname));
}

function parseCapturedEvents(requests: CapturedPostHogRequest[]): CapturedPostHogEvent[] {
  return requests.flatMap((request) => {
    try {
      const body = parsePostHogBody(request.body);
      if (Array.isArray(body)) {
        return body;
      }
      if (Array.isArray(body.batch)) {
        return body.batch;
      }
      return [body];
    } catch {
      return [];
    }
  });
}

function parsePostHogBody(body: Buffer): CapturedPostHogPayload {
  const bodyText = (body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : body).toString('utf8');
  try {
    // SAFETY: captured PostHog requests are decoded into the fixture's constrained event shape.
    return JSON.parse(bodyText) as CapturedPostHogPayload;
  } catch {
    const data = new URLSearchParams(bodyText).get('data');
    // SAFETY: captured PostHog requests are decoded into the fixture's constrained event shape.
    return data
      ? JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as CapturedPostHogPayload
      : {};
  }
}

test.beforeEach(async ({ page }) => {
  // Exercise desktop capture; the SDK drops WebDriver and HeadlessChrome client hints.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    // SAFETY: Chromium exposes these optional structured user-agent client hints.
    const clientHints = (navigator as Navigator & {
      userAgentData?: { brands: Array<{ brand: string; version: string }> };
    }).userAgentData;
    if (clientHints) {
      Object.defineProperty(clientHints, 'brands', {
        value: clientHints.brands.filter((entry) => entry.brand !== 'HeadlessChrome'),
      });
      Object.defineProperty(navigator, 'userAgentData', { value: clientHints });
    }
  });
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
});

test('bundled analytics preserves identity and opt-out without remote code, config or flags', async ({ page, baseURL }) => {
  if (!baseURL) throw new Error('Analytics network verification requires a base URL');
  const appOrigin = new URL(baseURL).origin;
  const identity = {
    distinctId: 'install:install_default_e2e',
    installId: 'install_default_e2e',
    identitySource: 'anonymous',
    appVersion: '2.1.2-test',
    platform: 'linux',
    electronVersion: 'test-electron',
    webDistinctId: 'web_default_e2e',
    webAttributionPresent: true,
    isFirstLaunch: true,
    previousVersion: null,
  };
  const requests: CapturedPostHogRequest[] = [];
  const remoteScripts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script' && new URL(request.url()).origin !== appOrigin) {
      remoteScripts.push(request.url());
    }
  });

  await page.route(`${POSTHOG_HOST}/**`, async (route) => {
    requests.push({
      url: route.request().url(),
      body: route.request().postDataBuffer() ?? Buffer.alloc(0),
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      // Exercise the SDK's JSON configuration path with features that would
      // otherwise lazy-load executable extensions from the analytics host.
      body: JSON.stringify({
        hasFeatureFlags: false,
        supportedCompression: ['gzip-js'],
        surveys: true,
        sessionRecording: { endpoint: '/s/', recorderVersion: 'v2' },
        autocaptureExceptions: true,
      }),
    });
  });

  await installElectronApiMock(page, {
    analyticsConsentShown: false,
    initialPreferences: { analytics_default_applied: 'false' },
    analyticsIdentity: identity,
    initialConfig: {
      analytics: {
        enabled: true,
        posthogApiKey: 'phc_test',
        posthogHost: POSTHOG_HOST,
        installId: identity.installId,
        distinctId: identity.distinctId,
        identitySource: identity.identitySource,
      },
    },
    mainAnalyticsEvents: [
      {
        eventName: 'app_opened',
        properties: { is_first_launch: true },
      },
    ],
  });

  await gotoApp(page);
  await expect(page.getByRole('button', { name: 'Settings' }).first()).toBeVisible({ timeout: 15000 });

  await expect.poll(() => parseCapturedEvents(requests).map((event) => event.event)).toEqual(
    expect.arrayContaining(['analytics_default_enabled', 'app_first_opened'])
  );

  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Privacy', exact: true }).click();
  await expect(page.getByText('Product analytics are on by default.')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Allow product analytics' })).toBeChecked();
  await expect.poll(() => parseCapturedEvents(requests).map((event) => event.event)).toContain('analytics_settings_disclosure_viewed');

  await expect.poll(() => parseCapturedEvents(requests).map((event) => event.event)).toEqual(
    expect.arrayContaining(['$identify', '$autocapture'])
  );
  const identified = parseCapturedEvents(requests).find((event) => event.event === '$identify');
  expect(identified?.properties?.distinct_id).toBe(identity.distinctId);
  expect(identified?.$set).toMatchObject({ install_id: identity.installId });
  // PostHog adds the page's own address to every event; Pane takes it out again.
  expect(JSON.stringify(parseCapturedEvents(requests))).not.toContain(new URL(baseURL).host);
  expect(flagOrConfigRequests(requests)).toEqual([]);
  expect(remoteScripts).toEqual([]);

  await page.getByRole('switch', { name: 'Allow product analytics' }).click();

  await expect.poll(() => parseCapturedEvents(requests).map((event) => event.event)).toEqual(
    expect.arrayContaining(['analytics_default_enabled', 'app_first_opened', 'analytics_settings_disclosure_viewed', 'analytics_opted_out'])
  );
  await expect(page.getByRole('switch', { name: 'Allow product analytics' })).not.toBeChecked();

  const events = parseCapturedEvents(requests);
  const defaultEnabled = events.find((event) => event.event === 'analytics_default_enabled');
  const firstOpened = events.find((event) => event.event === 'app_first_opened');
  const optedOut = events.find((event) => event.event === 'analytics_opted_out');

  for (const event of [defaultEnabled, firstOpened, optedOut]) {
    expect(event?.properties).toMatchObject({
      distinct_id: identity.distinctId,
      install_id: identity.installId,
      identity_source: identity.identitySource,
      app_version: identity.appVersion,
      platform: identity.platform,
    });
    expect(event?.properties?.$set).toMatchObject({
      install_id: identity.installId,
      app_version: identity.appVersion,
      platform: identity.platform,
    });
  }

  expect(firstOpened?.properties).toMatchObject({
    source: 'web_attribution',
    web_attributed: true,
    web_attribution_present: true,
    is_first_launch: true,
  });
  expect(flagOrConfigRequests(requests)).toEqual([]);
  expect(remoteScripts).toEqual([]);
});

test('a click on a link is counted without the link\'s address', async ({ page }) => {
  const links = [
    'https://github.com/secret-company/secret-repo/pull/12',
    'https://example.test/reset?key=secret-key#part',
    'file:///Users/ada/secret-repo/src/billing.ts',
    'src/secret-repo/billing.ts',
    'C:\\Users\\Ada\\secret-repo\\',
  ];
  const requests: CapturedPostHogRequest[] = [];
  await page.route(`${POSTHOG_HOST}/**`, async (route) => {
    requests.push({ url: route.request().url(), body: route.request().postDataBuffer() ?? Buffer.alloc(0) });
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await installElectronApiMock(page, {
    analyticsConsentShown: true,
    initialConfig: { analytics: { enabled: true, posthogApiKey: 'phc_test', posthogHost: POSTHOG_HOST } },
  });
  await gotoApp(page);
  await expect.poll(() => parseCapturedEvents(requests).map((event) => event.event)).toContain('$pageview');

  await page.evaluate((hrefs) => {
    for (const href of hrefs) {
      const link = document.createElement('a');
      link.setAttribute('href', href);
      // PostHog listens on the document first; the app must not open the link.
      link.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); });
      document.body.append(link);
      link.click();
      link.remove();
    }
  }, links);

  const clicks = () => parseCapturedEvents(requests).filter((event) => event.event === '$autocapture');
  await expect.poll(() => clicks().length).toBe(links.length);
  for (const click of clicks()) {
    expect(click.properties).toMatchObject({ $event_type: 'click', $elements_chain: expect.stringMatching(/^a:nth-child="\d+"nth-of-type="1";body:/) });
  }
  const sent = JSON.stringify(parseCapturedEvents(requests));
  for (const part of ['secret-', 'github.com', 'example.test', 'file:']) expect(sent).not.toContain(part);
});

for (const [name, analyticsConsentShown] of [
  ['under the legacy dialog', true],
  ['in config before the default-on check ran', false],
] as const) test(`an explicit opt-out made ${name} stays disabled and receives no default-on events`, async ({ page }) => {
  const identity = {
    distinctId: 'install:install_existing_opt_out_e2e',
    installId: 'install_existing_opt_out_e2e',
    identitySource: 'anonymous',
    appVersion: '2.1.2-test',
    platform: 'linux',
    electronVersion: 'test-electron',
    webAttributionPresent: false,
    isFirstLaunch: false,
    previousVersion: '2.1.1-test',
  };
  const requests: CapturedPostHogRequest[] = [];

  await page.route(`${POSTHOG_HOST}/**`, async (route) => {
    requests.push({
      url: route.request().url(),
      body: route.request().postDataBuffer() ?? Buffer.alloc(0),
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{}',
    });
  });

  await installElectronApiMock(page, {
    analyticsConsentShown,
    initialPreferences: { analytics_default_applied: 'false' },
    analyticsIdentity: identity,
    initialConfig: {
      analytics: {
        enabled: false,
        posthogApiKey: 'phc_test',
        posthogHost: POSTHOG_HOST,
        installId: identity.installId,
        distinctId: identity.distinctId,
        identitySource: identity.identitySource,
      },
    },
    mainAnalyticsEvents: [
      {
        eventName: 'app_opened',
        properties: { is_first_launch: false },
      },
    ],
  });

  await gotoApp(page);

  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Privacy', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Allow product analytics' })).not.toBeChecked();
  expect(requests.map((request) => request.url)).toEqual([]);
});

test('nothing is sent while the shell is asked about DO_NOT_TRACK, and onboarding does not wait for it', async ({ page }) => {
  const requests: CapturedPostHogRequest[] = [];
  await page.route(`${POSTHOG_HOST}/**`, async (route) => {
    requests.push({ url: route.request().url(), body: route.request().postDataBuffer() ?? Buffer.alloc(0) });
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  const analytics = { posthogApiKey: 'phc_test', posthogHost: POSTHOG_HOST };
  await installElectronApiMock(page, {
    analyticsConsentShown: false,
    initialPreferences: { analytics_default_applied: 'false', onboarding_repo_setup: 'false' },
    initialConfig: { analytics: { ...analytics, enabled: false, disabledByEnvironment: 'asking' } },
    mainAnalyticsEvents: [{ eventName: 'app_opened', properties: { is_first_launch: true } }],
  });

  await gotoApp(page);
  await expect(page.getByRole('dialog', { name: /Which agent do you use|Open your project/ })).toBeVisible();
  expect(requests).toEqual([]);

  // The shell exports nothing: main sends the config again, and what onboarding captured meanwhile goes out.
  await page.evaluate((allowed) => {
    // SAFETY: installElectronApiMock installs __paneTestElectronMock before navigation.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { emitConfigUpdated(updates: JsonObject): void } };
    mockWindow.__paneTestElectronMock.emitConfigUpdated({ analytics: allowed });
  }, { ...analytics, enabled: true });
  await expect.poll(() => parseCapturedEvents(requests).map((event) => event.event)).toContain('onboarding_started');
});

test('DO_NOT_TRACK in the environment sends nothing and locks the Settings switch off', async ({ page }) => {
  const requests: string[] = [];
  await page.route(`${POSTHOG_HOST}/**`, async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  await installElectronApiMock(page, {
    analyticsConsentShown: false,
    initialPreferences: { analytics_default_applied: 'false' },
    initialConfig: {
      analytics: { enabled: false, disabledByEnvironment: 'opted-out', posthogApiKey: 'phc_test', posthogHost: POSTHOG_HOST },
    },
    mainAnalyticsEvents: [{ eventName: 'app_opened', properties: { is_first_launch: true } }],
  });

  await gotoApp(page);
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Privacy', exact: true }).click();
  await expect(page.getByText('DO_NOT_TRACK or RUNPANE_TELEMETRY_DISABLED is set')).toBeVisible();
  const toggle = page.getByRole('switch', { name: 'Allow product analytics' });
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeDisabled();
  expect(requests).toEqual([]);
});
