# Analytics Invariants

These rules keep Pane's PostHog funnel person-stitchable and privacy-safe. Pane
turns product analytics on by default for new installs and for undecided
installs whose config doesn't store analytics off.
Privacy Settings clearly discloses that default and provides the opt-out.
Explicit choices from older versions must never be overwritten.

## Bundled Executable Code

Import the SDK through `posthog-js/dist/module.no-external` and keep
`disable_external_dependency_loading` enabled. This is PostHog's
[supported entry point for Electron](https://posthog.com/docs/libraries/js):
executable configuration, session replay, surveys, and other remote extensions
cannot load. All executable dependencies must come from the reviewed,
lockfile-pinned build. Do not add a second import from the default SDK entry point.

Keep `advanced_disable_flags` enabled. Pane uses no feature flags, and the SDK
then makes no `/array/<token>/config` or `/flags` requests. Those requests carry
the identity stored in localStorage, including after opt-out.

## Event Budget

PostHog's free tier takes 1,000,000 events per billing period for the whole
organization, and drops the rest until the next one. The events it drops are
lost, active-user counts included. So:

- Pane sends only the events it names. The SDK's own `$autocapture`,
  `$rageclick`, `$pageview`, `$pageleave` and `$opt_in` are off in
  `frontend/src/services/posthog.ts`; `app_opened` counts each launch.
- Identity (`$identify`, `$create_alias`) goes out when Pane starts and when
  analytics is turned on, never because settings were read. The two analytics
  effects in `frontend/src/App.tsx` depend on the analytics settings' values,
  never on the config object, which is new on every read.
- Active-user counts read `app_opened`, `app_heartbeat`, `app_closed`,
  `session_created`, `terminal_panel_created` and `panel_switched`. The first five
  are never throttled.
- An event that can repeat without a person acting, or that dashboards only
  count users by, is sent once per UTC day for the same properties: add it to
  `ONCE_A_DAY` in `main/src/services/analyticsManager.ts`. PostHog counts days in
  UTC too, so daily, weekly and monthly users stay exact.
- Before adding an event, estimate its monthly count: users × times per day × 30.

## Identity Comes First

Resolve analytics identity in the main process before the renderer captures any
analytics disclosure or choice event.

Required ordering:

1. Resolve GitHub CLI email, git email, or stable `install_id`.
2. Persist the analytics identity in config.
3. Capture `analytics_default_enabled` for an undecided install entering the
   default-on experiment.
4. Capture `analytics_opted_in` or `analytics_opted_out` for explicit Settings
   choices.
5. Capture `app_first_opened` and usage events only after the default or choice
   is applied.

Do not flush queued usage until the initial default or stored choice has been
resolved. Opting out must capture the choice marker directly, discard queued
usage, and leave the PostHog SDK opted out.

## Existing Choice Preservation

`analytics_consent_shown=true` records an explicit choice made under the legacy
opt-in dialog. Its stored `analytics.enabled` value is authoritative. The
`analytics_default_applied` distinguishes installs already processed by the
new experiment from previously undecided installs.

The default-on experiment never replaces a stored `analytics.enabled: false`.
When it finds `false` on an undecided install, it sends nothing, records
`analytics_default_applied` and leaves analytics off. That `false` is usually a
choice, since a fresh install's default is `true`. Builds before 2026-08-31 also
stored `false` by default, so an install that last ran one of them and never
answered the opt-in dialog stays off too: config can't tell the two apart.

## Analytics Off Means Off

`ConfigManager.isAnalyticsEnabled()` is the one gate for everything the main
process sends: forwarded usage events, error reports, `app_closed` and the
install heartbeat. It is off when any of these holds:

- "Allow product analytics" is off (`analytics.enabled: false`).
- `DO_NOT_TRACK` is set to anything but `0` or `false`, or
  `RUNPANE_TELEMETRY_DISABLED` is not empty, in Pane's own environment or in
  what the login shell exports. A Pane opened by its icon has no shell
  environment, so `main/src/utils/environmentOptOut.ts` asks the shell Pane's
  terminals use, once at startup, as an interactive login shell so that
  `.zshrc` counts; bash is also told to read `.bashrc`, which a login bash
  skips. Until it answers, analytics is off and events wait: main's, and what
  the renderer captures, such as `onboarding_started`. A yes sends them and a no
  throws them away (a crash that ends Pane before then is not reported). A shell that gives
  no answer in 10 seconds, or that a startup file replaces with another program,
  leaves it off until Pane restarts. Pane asks that one shell only, so it does
  not see an opt-out made only inside a WSL distro, or only in a second Windows
  shell (a PowerShell profile while the terminals use Git Bash). Settings tells
  people on Windows to set it there, as a Windows environment variable. A
  `DO_NOT_TRACK` in Pane's own environment
  outranks both of the shell's. The leaderboard, which a person joins by hand,
  sends nothing while `DO_NOT_TRACK` is set; `RUNPANE_TELEMETRY_DISABLED` and a
  shell that gave no answer don't stop it.
  The config the renderer receives then says `enabled: false` with
  `disabledByEnvironment` (`rendererConfig` in `main/src/ipc/config.ts`): its
  value is `opted-out`, `development`, `asking` or `unanswered`. The renderer sends nothing,
  the default-on experiment waits, and Settings locks the switch with a note.
  config.json keeps its own value.
- Pane runs from source (not packaged), or `CI` is set to anything but `0` or
  `false`. Each test launch has a new data directory, so to PostHog it is a new
  install and a new user. `DO_NOT_TRACK=0` doesn't change this. Other CI variables
  only tag events, because a person can have `JENKINS_URL` set for a tool. `disabledByEnvironment` is `development`.
- config.json exists but Pane has not read it since launch, because it is not
  JSON or a field fails to decode. Pane can't know whether it holds an off, so
  analytics stay off until the file reads, and the renderer receives
  `enabled: false`. The off is never saved: analytics writes made meanwhile
  (the install ID, identity) are dropped, so once the file reads, its
  analytics settings stand as they were.

## Addresses Stay on This Computer

PostHog adds addresses to events after its own masking: the page's (`$current_url`, `$pathname`,
`$host` and their `$initial_` and `$session_entry_` copies) and its referrer. `removeAddresses` in
`frontend/src/services/posthog.ts` takes all of them out as the SDK's `before_send` step, along
with any other name or value that is a whole path or holds a full address. The names that say who the
event is about (`distinct_id`, `git_user_name`) stay. It is a net, not a licence: a path inside a
sentence, a relative path and Pane's direct captures don't pass through it, so never put one in an event. Keep it the last step.

## Required Event Context

Every first-run funnel event must include:

- `distinct_id`
- `install_id`
- `app_version`
- `platform`
- `identity_source`

The event should also set person properties when the identity is known
(`personProperties` in `frontend/src/services/posthog.ts`):

- `install_id`
- `identity_source`
- `github_username`
- `github_email`
- `git_email`
- `git_email_sha256`
- `git_user_name`
- `app_version`
- `platform`

Privacy Settings must disclose that analytics can be associated with locally
available GitHub or Git account details, including a username or email. Do not
describe this telemetry as anonymous while those person properties are sent.

## Opt-Out Is Still Identified

Capture `analytics_opted_out` with identity context before disabling analytics.
After that capture, discard queued usage events and keep analytics disabled.

This records who opted out without sending their later product usage. After
opt-out, Pane sends no analytics requests, including the install heartbeat.

## Install Heartbeat

While analytics is on, the main process sends `app_heartbeat` at launch and
every 24 hours while Pane runs, so active installs stay countable
(`startHeartbeat` in `main/src/services/analyticsManager.ts`). Each beat reads
the "Allow product analytics" setting, so turning it off stops the next beat. Its properties
are exactly `distinct_id: install:<installId>`, `app_version`, `platform`, the
environment tags below and `$process_person_profile: false`. It creates an install ID if the install has
none, and never sends `$set`, account or Git details. PostHog still shows it on
an existing person already linked to that install ID, and derives location from
the request IP.

Only the installed app sends it: a packaged build on the default data directory
(no `PANE_DIR`, `FOOZOL_DIR` or `--pane-dir`). Analytics off, `DO_NOT_TRACK`
or `RUNPANE_TELEMETRY_DISABLED` turns it off, as it does all analytics.

Settings › Privacy discloses the payload. Adding a property means changing that
copy and this section in the same PR.

## Environment Tags

`app_heartbeat` and the events Pane captures itself (`capture`, direct
captures such as `app_first_opened`, and main-process events such as
`app_opened` forwarded through the renderer) say where Pane runs, so dashboards
can tell people apart from automated installs. `$identify`, `$set` and
`$create_alias`, which the PostHog SDK builds, don't carry them. A Pane from source or with
`CI` set sends nothing at all. The main process detects them once
per launch (`main/src/utils/analyticsEnvironment.ts`) and sends them on the
analytics identity, never saving them to config:

| Property | Values |
|---|---|
| `ci` | a CI variable the runpane wrappers also check is set (the lists are kept equal by a test) |
| `ci_provider` | `github_actions`, `gitlab`, `buildkite`, `circleci`, `azure_pipelines`, `jenkins`, `teamcity`, `codebuild`, `other` (bare `CI`), or `none` |
| `container` | Linux only: `/.dockerenv`, `/run/.containerenv`, a `container` variable other than `flatpak`, or a Docker, Kubernetes, containerd, Podman or LXC cgroup. Toolbox, distrobox and devcontainers count too |
| `display` | `native` on macOS and Windows; on Linux `wayland`, `x11`, `virtual` (the X server is Xvfb, except under Xpra or Chrome Remote Desktop, which people use) or `none` |
| `in_wsl` | Linux under WSL (`WSL_DISTRO_NAME` or a Microsoft kernel). Not `wsl`: `onboarding_completed` already sends `wsl` for a WSL repository path |
| `packaged` | a packaged build |
| `custom_pane_dir` | started with `PANE_DIR`, `FOOZOL_DIR` or `--pane-dir` |
| `automated` | `ci`, or a `virtual` or `none` display. A container alone isn't automated: people run Pane in toolbox or a devcontainer with their real display, and a CI container is caught by `ci` or its display |

They carry no paths, hostnames or environment values. Older app versions send
none of them, so treat a missing tag as unknown, not as a person. A Linux
headless daemon has no display, so it counts as automated.

## Config Saves Preserve Analytics Fields

Renderer settings updates must deep-merge analytics config instead of replacing
it. In particular, do not drop the identity fields in `analytics`
(`shared/types/config.ts`):

- `installId`
- `distinctId`
- `identitySource`
- `githubUsername`, `githubEmail`, `gitEmail`, `gitEmailHash`, `gitUserName`

## Attribution and Versioning

When web attribution is present, emit attribution events with the same
`distinct_id` and `install_id` as consent and usage events.

App version should come from the running app context and be attached to disclosure,
first-open, usage, attribution, and close events. This lets PostHog distinguish
current users from older installs.

The app joins the web visitor id and the install id to the desktop id with
`$create_alias`. PostHog merges the `alias` id into the `distinct_id` person and
refuses an `alias` id whose person is already identified, so the `alias` is
always the id that is new:

- Web visitor id: `distinct_id` = desktop id, `alias` = web visitor id.
- Install id, desktop id unchanged since the last launch (or first launch):
  `distinct_id` = desktop id, `alias` = `install:<id>`.
- Install id, desktop id changed since the last launch: `distinct_id` =
  `install:<id>`, `alias` = new desktop id. The main process reads the stored
  desktop id before this launch overwrites it and passes it as
  `previousDistinctId`.
- No install alias when the desktop id is `install:<id>`.

The SDK path (`posthog.alias(alias, original)`) and the direct HTTP path used
when opting out send the same pairs.

## Remote Pane Privacy

Remote Pane analytics must use explicit sanitized events. Do not rely on
autocapture for Remote Pane connection-code, token, host, or command surfaces.
Any UI that renders or accepts `pane-remote://` codes, remote access tokens, or
remote setup commands must include `ph-no-capture`.

SSH host aliases from the user's SSH config never go into events or logs sent
off the machine. The SSH hosts sidebar section and the SSH view carry
`ph-no-capture`.

Remote Pane events must never include:

- connection codes
- bearer tokens
- token hashes
- base URLs
- hostnames or IP addresses
- profile labels
- client labels
- device labels
- raw error messages
- local paths or Pane data directories
- remote runtime ids

Allowed properties should stay enum-like: `surface`, `role`, `flow`, `result`,
`tunnel_preference`, `tunnel_kind`, `data_mode`, `client_kind`,
`connection_mode`, `failure_stage`, `failure_category`, `failed_check`, and
connected-client count buckets.

`failed_check` names the checklist row that failed. Connect checks send it on
`remote_pane_client_connection_failed` with `failure_stage: connection_check`:
`tailscale_here`, `host_offline`, `host_unreachable`, `pane_not_running`,
`sign_in_rejected`, `password_required`, `owner_only`, `workspace_restore`.
Set Up Host sends it on `remote_pane_host_setup_failed`: `setup_service`,
`setup_port`, `setup_tailscale`, `setup_https`, `setup_code`, `setup_daemon`.
The sanitizer drops any other value.

## Remote Pane Event Catalog

| Event | Primary source | Funnel role |
|---|---|---|
| `remote_pane_host_setup_started` | `main/src/ipc/remoteDaemon.ts` | Host setup started |
| `remote_pane_host_setup_succeeded` | `main/src/ipc/remoteDaemon.ts` | Host setup completed |
| `remote_pane_host_setup_failed` | `main/src/ipc/remoteDaemon.ts`, `main/src/daemon/remoteTransportController.ts` | Host setup or transport failed |
| `remote_pane_setup_terminal_opened` | `main/src/ipc/remoteDaemon.ts` | Setup command opened in terminal |
| `remote_pane_connection_code_created` | `main/src/ipc/remoteDaemon.ts` | Host code created |
| `remote_pane_connection_pair_created` | `main/src/ipc/remoteDaemon.ts` | Advanced paired connection created |
| `remote_pane_connection_code_imported` | `main/src/ipc/remoteDaemon.ts` | Client imported code |
| `remote_pane_connection_code_import_failed` | `main/src/ipc/remoteDaemon.ts` | Client import failed |
| `remote_pane_client_connect_started` | `main/src/daemon/client/remotePaneClient.ts` | Desktop client connection started |
| `remote_pane_client_connected` | `main/src/daemon/client/remotePaneClient.ts`, `main/src/daemon/httpApiServer.ts` | Desktop client connected |
| `remote_pane_client_connection_failed` | `main/src/daemon/client/remotePaneClient.ts` | Desktop client initial connect or connection check failed; background state refreshes send nothing |
| `remote_pane_client_disconnected` | `main/src/daemon/client/remotePaneClient.ts`, `main/src/daemon/httpApiServer.ts` | Desktop client disconnected |
| `remote_pane_profile_deleted` | `main/src/ipc/remoteDaemon.ts` | Client profile removed |
| `remote_pane_host_access_cleared` | `main/src/ipc/remoteDaemon.ts` | Host access revoked |
| `remote_pane_host_clients_disconnected` | `main/src/ipc/remoteDaemon.ts` | Host disconnected clients |
| `remote_pane_host_transport_started` | `main/src/daemon/remoteTransportController.ts` | Host transport live |
| `remote_pane_host_transport_stopped` | `main/src/daemon/remoteTransportController.ts` | Host transport stopped |
| `remote_pane_pwa_client_connected` | `main/src/daemon/httpApiServer.ts` | Browser/PWA client connected |
| `remote_pane_pwa_client_disconnected` | `main/src/daemon/httpApiServer.ts` | Browser/PWA client disconnected |
| `remote_pane_remote_runtime_used` | `main/src/daemon/client/remotePaneClient.ts` | Remote runtime actually used |

## Pairing and Certificate Events

Four events count how devices pair with a computer. Their properties are
enums only: never a device label, computer id, hostname, IP address or
error message.

| Event | Source | Properties |
|---|---|---|
| `pairing_opened` | `frontend/src/hooks/pairingReport.ts`, once per opening of Add a device that shows its Phone tab | `qr`: `shown` or `paused`; when paused, `paused_reason`: `certificate_limit`, `relay_unreachable`, `other` or `not_ready` (closed before a code was ready) |
| `pairing_failed` | the same, once per reason per opening | `reason`: `certificate_limit`, `relay_unreachable` (phone access couldn't start), `timeout` (a code ran out unused) or `other` (the code couldn't be made) |
| `pairing_completed` | `main/src/daemon/httpApiServer.ts`, when a pairing code or glasses secret is traded for a token | `device`: `phone`, `computer` or `glasses`; `route`: `relay`, `direct` (a direct path the relay set up), `lan`, `tailscale`, or `other` (a loopback tunnel such as SSH) |
| `certificate_issued` | `main/src/daemon/relay/computerCertificate.ts` through `main/src/services/pairingAnalytics.ts` | `ca`: `letsencrypt` or `google`; `renewal`: whether it replaced a certificate this computer held. Other CAs send nothing. `renewal: false` counts new computers on Pane relay |

The main-process events go through `AnalyticsManager.track`, so the opt-out
gate above applies; the renderer's go through `capture`. Relay-side counts
(computers online, clients per computer) come from the relays' own logs, not
PostHog: see [relay/deploy/RUNBOOK.md](../relay/deploy/RUNBOOK.md#watch).

## Failure Volume and Error Privacy

Keep core desktop activity (`app_opened`, `app_closed`, `session_created`,
`panel_switched`, `terminal_panel_created`); `panel_switched` is sent once a day
for each pair of tab types. Neither wrapper emits routine
command starts or successes. Preserve sanitized wrapper failures and download
lifecycle events; honor explicit local analytics opt-out as well as CI,
`DO_NOT_TRACK` (anything but `0` or `false`) and `RUNPANE_TELEMETRY_DISABLED`.

`runpane_wrapper_command_failed` reports thrown errors, and non-zero exits from
`install` or `update` only (also when setup runs them) (`runTrackedCommand` in
`packages/runpane/src/cli.ts` and `run_tracked_command` in the pip `cli.py`).
Other exit codes are documented results and send nothing. Polling and status
commands (`panes list`, `panels wait`, `watch`, `panes archive`,
`workspace state`, `agents status`, `doctor`) send no failure events, and
neither does a `not_found` failure outside `install` and `update`
(`isExpectedFailure` in `packages/runpane/src/telemetry.ts`,
`_is_expected_failure` in the pip `telemetry.py`). The event carries
`error_code` (the code the `--json` error prints) and a `failure_category` read
from that code and the message's first line. Both wrappers share
`<PANE_DIR>/runpane-wrapper-telemetry.json`: one failure event per cause per
hour and at most 10 failure events per hour per install.

Local control emits only `runpane_local_control_failed` for thrown failures or
handled `ok: false` results. Normal wait deadlines and optional agent
unavailability are excluded. A `panes create` or `panels create` result reports
its first failed item's error code, or why the agent was not ready
(`no-agent-detected`, `agent-not-ready`, `command-exited`, `agent-blocked`,
`readiness-timeout`) or that the starting message was not confirmed
(`delivery-unverified`). `error_code` is one of those, a listed errno, or a
Pane `ERR_*` code; anything else is `unknown`. Its properties are `action`, `status`, `command_ok`,
`failure_kind`, `error_type`, `error_code`, and `failure_category`, plus app version,
platform and Electron version. Each coarse operation/category/code combination
reports at most once per 24 hours, with an overall cap of 20 per hour per
app process. Limits are in memory and reset on restart. Local logging remains
independent of analytics suppression.

Production ingestion drops legacy `runpane_wrapper_command_started`,
`runpane_wrapper_command_succeeded`, and `runpane_local_control`. Keep the new
failure event name separate so useful failures survive these exclusions.

PostHog `$exception` events are reserved for app errors: renderer global errors
and unhandled rejections, React error boundaries, unexpected renderer crashes/OOM,
main uncaught exceptions, and shutdown errors. Console errors and handled CLI
failures never become exceptions. Exceptions have their own five-minute
deduplication and 20-per-hour cap. Both error event paths send directly from main
through PostHog's capture API, with at most four concurrent requests and a 1.5s
timeout; neither waits for delivery. Errors obey analytics opt-out and use only
the existing install UUID identity, without person-profile updates, account
properties, SDK URL enrichment or persistent error storage.

Exception payloads contain coarse source, built-in error type, allowlisted error
code/category, version/platform, a fixed message, and up to ten packaged app JS
frames. Frames contain relative app filenames and numeric line/column offsets,
never absolute paths, function names or source context. Raw messages, causes,
CLI argv, terminal contents, prompts, source code, repository paths, usernames,
home paths and environment values are excluded. Development/server URLs and
external dependency frames are omitted. Autocapture, page views and
automatic exception capture are disabled. Session replay policy is unchanged.

Main fatal capture uses `uncaughtExceptionMonitor`, preserving exit behavior.
Delivery during process exit is best effort. Native main-process aborts and
segfaults cannot be captured by JavaScript; there is no minidump uploader or
source-map upload pipeline. Renderer process loss reports a coarse crash reason
without a native stack. Native crash reporting remains a separate follow-up.
PostHog's [Electron support request](https://github.com/PostHog/posthog/issues/43993)
does not provide native Electron crash support. The payload follows the supported
[manual exception schema](https://posthog.com/docs/error-tracking/installation/manual)
for JavaScript errors; this is not a replacement for native Electron crash reporting.
Source-map symbolication is not wired or verified: current reports contain
packaged JavaScript offsets only, and a future source-map upload integration must
be verified against a packaged build before claiming original TypeScript locations.

## Test Coverage

Changes to disclosure, analytics config, or first-run event ordering should update
or add coverage in:

- `main/src/services/analyticsIdentity.test.ts`
- `main/src/services/analyticsManager.test.ts` (error events, the heartbeat, and which events repeat or go once a day)
- `main/src/utils/analyticsEnvironment.test.ts` (environment tags)
- `main/src/utils/environmentOptOut.test.ts` (DO_NOT_TRACK in the environment and in the login shell; a Pane from source or with CI set)
- `frontend/src/services/posthog.test.ts` (aliases and environment tags on events)
- `frontend/src/services/posthogAddresses.test.ts` (what a launch sends, and no address or path in it)
- `main/src/services/pairingAnalytics.test.ts` and `frontend/src/hooks/pairingReport.test.ts` (pairing and certificate events)
- `tests/analytics-consent.spec.ts`

The Playwright test should verify both event order and payload shape, including
SDK identity events, that identity goes out once however often settings are read,
and reject external script, `/config` and
`/flags` requests.
