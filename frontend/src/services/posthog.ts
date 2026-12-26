import posthog, { type CaptureResult } from 'posthog-js/dist/module.no-external';
import type { AnalyticsIdentity } from '../../../shared/types/config';
import type { JsonValue } from '../../../shared/validation/boundaryDecoder';

const DEFAULT_API_KEY = 'phc_wir25CCsjr2NsZGEdlWNdvwcNG1XDjhxc9RyL5KDCf1';
const DEFAULT_HOST = 'https://runpane.com/api/c';

let currentApiKey: string | undefined;
let currentHost: string | undefined;
let currentEnabled: boolean | undefined;
let currentIdentity: AnalyticsIdentity | undefined;

type AnalyticsPropertyValue = JsonValue | undefined;
export interface AnalyticsProperties { [key: string]: AnalyticsPropertyValue }

export interface PendingAnalyticsEvent {
  eventName: string;
  properties?: AnalyticsProperties;
}

let pendingEvents: PendingAnalyticsEvent[] = [];

export interface PostHogConfig {
  enabled: boolean;
  posthogApiKey?: string;
  posthogHost?: string;
  identity?: AnalyticsIdentity;
}

export interface PostHogInitOptions {
  flushPendingEvents?: boolean;
}

interface CompactAnalyticsProperties {
  [key: string]: JsonValue;
}

interface DirectCaptureTarget {
  token: string;
  host: string;
  distinctId: string;
}

function compactProperties(properties: AnalyticsProperties): CompactAnalyticsProperties {
  const compacted: CompactAnalyticsProperties = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== undefined) compacted[key] = value;
  }
  return compacted;
}

// What PostHog fills with an address, or with the window title (the open Pane's name).
const ADDRESS_KEY = /^(?:\$.*(?:url|host|pathname|referrer|referring_domain)|attr__href|title)$/;
// Any other name or value that is a whole path, or holds a full address.
const ADDRESS = /:\/\/|^(?:mailto:|(?:~|\.{1,2}|[a-z]:)?[\\/])/i;

// Who the event is about. A git name can be an address, and PostHog can't place an event without these.
const IDENTITY_KEY = /^(?:distinct_id|alias|\$user_id|\$device_id|\$anon_distinct_id|git_user_name)$/;

/**
 * The last step before the SDK sends an event. PostHog adds addresses after its own masking: a clicked link's,
 * this page's, and where the page was opened from. A link can name a private repository and a page's path the
 * person's account, and Settings › Privacy says Pane never collects repository paths.
 */
function removeAddresses(event: CaptureResult | null): CaptureResult | null {
  if (!event) return null;
  const { properties, $set, $set_once } = event;
  // The SDK sends events as JSON, so reading them back as JSON loses nothing that would have been sent.
  const cleaned: Pick<CaptureResult, 'properties' | '$set' | '$set_once'> = JSON.parse(
    JSON.stringify({ properties, $set, $set_once }),
    (key, value) => !IDENTITY_KEY.test(key) && (ADDRESS_KEY.test(key) || ADDRESS.test(key) || ADDRESS.test(value)) ? undefined : value,
  );
  // The clicked elements come a second time as one string, the link's address inside. Write it again without.
  if (properties.$elements_chain) {
    const elements: Array<{ tag_name: string; nth_child: number; nth_of_type: number }> = cleaned.properties.$elements ?? [];
    cleaned.properties.$elements_chain = elements
      .map((element) => `${element.tag_name}:nth-child="${element.nth_child}"nth-of-type="${element.nth_of_type}"`)
      .join(';');
  }
  return { ...event, ...cleaned };
}

function personProperties(identity?: AnalyticsIdentity): Record<string, JsonValue> {
  if (!identity) return {};

  return compactProperties({
    install_id: identity.installId,
    identity_source: identity.identitySource,
    github_username: identity.githubUsername,
    github_email: identity.githubEmail,
    git_email: identity.gitEmail,
    git_email_sha256: identity.gitEmailHash,
    git_user_name: identity.gitUserName,
    app_version: identity.appVersion,
    platform: identity.platform,
  });
}

function contextProperties(identity = currentIdentity): Record<string, JsonValue> {
  if (!identity) return {};

  return compactProperties({
    install_id: identity.installId,
    identity_source: identity.identitySource,
    github_username: identity.githubUsername,
    git_email_sha256: identity.gitEmailHash,
    app_version: identity.appVersion,
    platform: identity.platform,
    electron_version: identity.electronVersion,
    ...identity.environment,
    web_attributed: Boolean(identity.webDistinctId || identity.webAttributionPresent),
    web_attribution_present: identity.webAttributionPresent,
    is_first_launch: identity.isFirstLaunch,
    previous_version: identity.previousVersion,
  });
}

function installDistinctId(identity = currentIdentity): string | undefined {
  if (!identity?.installId) return undefined;

  const distinctId = `install:${identity.installId}`;
  return distinctId === identity.distinctId ? undefined : distinctId;
}

// PostHog refuses an alias whose person is already identified, so the alias
// names whichever id is new. After the desktop id changes, the install id's
// person is identified and only the new desktop id can be the alias.
function installAlias(identity = currentIdentity): { distinctId: string; alias: string } | undefined {
  const installIdDistinctId = installDistinctId(identity);
  if (!installIdDistinctId || !identity?.distinctId) return undefined;

  const desktopIdChanged = Boolean(identity.previousDistinctId && identity.previousDistinctId !== identity.distinctId);
  return desktopIdChanged
    ? { distinctId: installIdDistinctId, alias: identity.distinctId }
    : { distinctId: identity.distinctId, alias: installIdDistinctId };
}

function identifyUser(config: PostHogConfig): void {
  currentIdentity = config.identity;
  if (!config.enabled || !config.identity) return;

  posthog.identify(config.identity.distinctId, personProperties(config.identity));
}

function directCaptureTarget(identity = currentIdentity): DirectCaptureTarget {
  const posthogDistinctId = posthog.get_distinct_id?.();

  return {
    token: currentApiKey || DEFAULT_API_KEY,
    host: currentHost || DEFAULT_HOST,
    distinctId:
      identity?.distinctId
        ? identity.distinctId
        : posthogDistinctId
        ? posthogDistinctId
        : `anon_${crypto.randomUUID()}`,
  };
}

async function directCapture(
  eventName: string,
  properties?: AnalyticsProperties,
  identity = currentIdentity,
  options: { processPersonProfile?: boolean; distinctId?: string } = {}
): Promise<void> {
  const { token, host, distinctId } = directCaptureTarget(identity);
  const eventDistinctId =
    options.distinctId
      ? options.distinctId
      : distinctId;
  const shouldProcessPersonProfile = Boolean(options.processPersonProfile && identity);

  const payload = {
    api_key: token,
    event: eventName,
    properties: compactProperties({
      ...contextProperties(identity),
      ...properties,
      distinct_id: eventDistinctId,
      token,
      $lib: 'posthog-js',
      ...(shouldProcessPersonProfile
        ? { $set: personProperties(identity) }
        : { $process_person_profile: false }),
    }),
    timestamp: new Date().toISOString(),
  };

  try {
    await fetch(`${host.replace(/\/$/, '')}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    });
  } catch (error) {
    console.error(`[PostHog] Failed to capture ${eventName}:`, error);
  }
}

export function initPostHog(config: PostHogConfig, options: PostHogInitOptions = {}): void {
  const apiKey = config.posthogApiKey || DEFAULT_API_KEY;
  const host = config.posthogHost || DEFAULT_HOST;

  const needsInit = currentApiKey !== apiKey || currentHost !== host;

  if (needsInit) {
    posthog.init(apiKey, {
      api_host: host,
      // Keep executable analytics code inside the reviewed, lockfile-pinned bundle.
      disable_external_dependency_loading: true,
      // Pane uses no feature flags. This also stops the remote-config request
      // and the /flags refresh, which send stored identity even when opted out.
      advanced_disable_flags: true,
      // Restrict autocapture to interactive elements only — prevents capturing
      // sensitive text content (code, prompts) from non-interactive UI areas
      autocapture: {
        css_selector_allowlist: [
          'button',
          'a',
          '[role="button"]',
          '[role="tab"]',
          '[role="menuitem"]',
          'input[type="checkbox"]',
          'input[type="radio"]',
          'select',
        ],
      },
      mask_all_text: true,
      mask_all_element_attributes: true,
      before_send: removeAddresses,
      // Error boundaries report sanitized app exceptions through main. Never
      // capture console errors (which can contain CLI output, code or prompts).
      capture_exceptions: false,
      capture_pageview: true,
      persistence: 'localStorage',
      opt_out_capturing_by_default: true,
    });

    currentApiKey = apiKey;
    currentHost = host;
  }

  // SDK already initialized with same key/host — just sync opt-in state.
  if (currentEnabled !== config.enabled) {
    if (config.enabled) {
      posthog.opt_in_capturing();
    } else {
      posthog.opt_out_capturing();
    }
    currentEnabled = config.enabled;
  }

  identifyUser(config);

  // What waited for a yes is not sent after a no, nor when the person turns analytics on later.
  if (!config.enabled) discardPendingEvents();
  else if (options.flushPendingEvents !== false) flushPendingEvents();
}

export function queuePendingEvent(event: PendingAnalyticsEvent): void {
  pendingEvents.push({
    eventName: event.eventName,
    properties: event.properties,
  });
}

export function flushPendingEvents(): void {
  const eventsToSend = pendingEvents;
  pendingEvents = [];

  for (const event of eventsToSend) {
    capture(event.eventName, event.properties);
  }
}

export function discardPendingEvents(): void {
  pendingEvents = [];
}

// The web visitor id is always new to the desktop person, so it is the alias.
export function aliasWebVisitor(webDistinctId?: string, distinctId = currentIdentity?.distinctId): void {
  if (!webDistinctId || !distinctId || webDistinctId === distinctId) return;

  try {
    posthog.alias(webDistinctId, distinctId);
  } catch (error) {
    console.error('[PostHog] Failed to alias web visitor:', error);
  }
}

export function aliasInstallIdentity(identity = currentIdentity): void {
  const pair = installAlias(identity);
  if (!pair) return;

  try {
    posthog.alias(pair.alias, pair.distinctId);
  } catch (error) {
    console.error('[PostHog] Failed to alias install identity:', error);
  }
}

export async function aliasWebVisitorDirect(identity = currentIdentity): Promise<void> {
  if (!identity?.webDistinctId || identity.webDistinctId === identity.distinctId) return;

  await directCapture(
    '$create_alias',
    { alias: identity.webDistinctId },
    identity,
    {
      distinctId: identity.distinctId,
      processPersonProfile: true,
    }
  );
}

export async function aliasInstallIdentityDirect(identity = currentIdentity): Promise<void> {
  const pair = installAlias(identity);
  if (!pair) return;

  await directCapture(
    '$create_alias',
    { alias: pair.alias },
    identity,
    {
      distinctId: pair.distinctId,
      processPersonProfile: true,
    }
  );
}

/**
 * Capture a single event and then opt out of capturing.
 *
 * Sends the event directly via HTTP instead of toggling the SDK's global
 * opt-in state, so no other events (autocapture, pageviews, etc.) can leak
 * during the flush window.
 */
export async function captureAndOptOut(
  eventName: string,
  properties?: AnalyticsProperties,
  identity = currentIdentity
): Promise<void> {
  currentIdentity = identity;
  await directCapture(eventName, properties, identity, {
    processPersonProfile: Boolean(identity),
  });
  posthog.opt_out_capturing();
  currentEnabled = false;
}

export function capture(eventName: string, properties?: AnalyticsProperties): void {
  // The SDK drops what it gets before init, which waits until Pane knows whether it may send anything.
  if (!currentApiKey) return queuePendingEvent({ eventName, properties });
  try {
    posthog.capture(eventName, compactProperties({
      ...contextProperties(),
      ...properties,
    }));
  } catch (error) {
    console.error('[PostHog] Failed to capture event:', error);
  }
}

/**
 * Capture a single event directly, regardless of SDK opt-in state, without
 * toggling opt-in afterward. Counterpart to captureAndOptOut: that one is for
 * the decline click; this one is for deterministic consent/funnel markers.
 *
 * Sends the event directly via HTTP so it bypasses the SDK's opt-in gate.
 * Same network path as captureAndOptOut, just without the opt-out flip.
 *
 * Use this sparingly. The legitimate cases are funnel-completeness and
 * disclosure/choice events that must be captured in a strict order:
 * analytics_default_enabled, settings disclosure/explicit choices, and
 * app_first_opened.
 */
export async function captureUnconditionally(
  eventName: string,
  properties?: AnalyticsProperties,
  identity = currentIdentity
): Promise<void> {
  currentIdentity = identity;
  await directCapture(eventName, properties, identity, {
    processPersonProfile: Boolean(identity),
  });
}

export async function captureAppFirstOpened(identity = currentIdentity): Promise<void> {
  if (!identity?.isFirstLaunch && !identity?.webAttributionPresent) return;

  await captureUnconditionally('app_first_opened', {
    source: identity.webAttributionPresent ? 'web_attribution' : 'first_launch',
  }, identity);
}

export { posthog };
