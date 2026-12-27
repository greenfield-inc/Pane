# Native Pane mobile companion

To use Pane on an iPhone, get [Pane - Remote Coding Agents](https://apps.apple.com/app/id6808839038) on the App Store, built from `native/`. To develop the app, see [native/README.md](../native/README.md). This page covers what the host and its operator set up: push delivery and iOS releases.

Even G2 glasses pair from the native app's **Settings › Glasses**; see [Use Pane from Even G2 glasses](EVEN_G2_GLASSES.md).

## The app on the phone

Saved connections and bearer tokens are in Keychain on iOS and EncryptedSharedPreferences on Android. On iPhone, while a Pane widget is placed, each saved computer's address and token are also kept as a second copy in the keychain group the widget extension shares, so the widgets can read the computers while Pane is closed; the copy is removed when the last widget or the computer is removed (`native/README.md`, The iPhone widgets refresh themselves). Removing a saved connection in the native app makes a best-effort authenticated per-installation revoke before deleting the local bearer token; if the host is unreachable, rotate that host's pairing credential to revoke it server-side. Browser PWA storage remains browser `localStorage`.

Voice dictation uses the transcription provider configured on the host. In the Expo app (`native/`), tapping the mic on a host without voice keys opens a sheet that asks for the one key the mode needs (live: Deepgram; recorded: fal), with OpenRouter as an optional key that cleans up the transcript. It saves them to the host through `remote:settings:update`, then starts recording. Saved keys show only as "Set", and Settings › Voice replaces them; see `native/README.md` (The composer). Both platforms declare the microphone permission (`microphonePermission` in `native/app.json`), and the app requests it when recording starts. Test both allowing and denying microphone access on a device before distributing a mobile build. The launcher icons reuse the existing opaque 1024px Pane artwork in `main/assets/icon.png`.

## Push delivery operator setup

Push is host-originated: killed-app delivery is an APNs alert (iOS) or FCM notification payload (Android), not a local notification or background JavaScript claim. The host sends the Pane or Session name and routing metadata; see the payload details below.

For iOS, register `com.dcouple.pane.mobile` (or your signed bundle identifier), enable Push Notifications, and add the capability in Xcode. Then give one host the APNs key in Settings → Integrations → iPhone notifications: choose the `.p8` file and enter the team ID. Pane shares it with your other hosts through your paired devices ([Shared integration keys](SHARED_CREDENTIALS.md)). A host can instead read it from its service environment, which wins over the shared key and is never shared:

```bash
PANE_APNS_TEAM_ID=... PANE_APNS_KEY_ID=... PANE_APNS_KEY_PATH=/secure/path/AuthKey.p8 PANE_APNS_TOPIC=com.dcouple.pane.mobile PANE_APNS_ENVIRONMENT=sandbox
```

The phone's build decides which APNs endpoint accepts its token: an Expo dev client uses the sandbox, TestFlight and App Store builds use production. The host sends to the key's environment first (`PANE_APNS_ENVIRONMENT`, or the environment chosen in Integrations). When Apple answers `BadDeviceToken`, it tries the other endpoint once and remembers on that registration the one that accepted. It revokes the registration only when both refuse. Never place the `.p8` key in this repository, the app bundle, or a mobile build setting.

Push needs Dcouple's APNs key, because only that key can send to the published app. A computer without it reports "No Apple push key" to the phone until the key reaches it.

### Dcouple's credentials

These are the provider credentials Dcouple uses for `com.dcouple.pane.mobile`. Only paths and IDs are listed here; the files stay outside git.

- **APNs:** team `FBM5YSF467`, key ID `DGM25BV23X` (team scoped, sandbox and production). The key file is `AuthKey_DGM25BV23X.p8`, kept at `~/.config/pane/apns/` (mode 600) on the machine that created it. Load it once in Settings → Integrations on one host, or copy it to a host outside the repo and set:

  ```bash
  PANE_APNS_TEAM_ID=FBM5YSF467
  PANE_APNS_KEY_ID=DGM25BV23X
  PANE_APNS_KEY_PATH=/secure/path/AuthKey_DGM25BV23X.p8
  PANE_APNS_TOPIC=com.dcouple.pane.mobile
  PANE_APNS_ENVIRONMENT=production   # TestFlight and App Store builds; use sandbox for Expo dev-client builds
  ```

  A host launched as a service reads these from its service environment (systemd unit, launchd plist, or the shell that runs `pnpm daemon:headless`). `mobile:push-status` reports `APNs delivery is configured.` once they're valid.
For Android, create a Firebase Android app with the same application ID and download its real `google-services.json` to `native/google-services.json`. The host then needs a way to call FCM as a sender service account. It supports two ways to do that:

**Keyless (recommended).** The host impersonates a sender service account with the operator's own gcloud login, so no key file exists anywhere. This is the only option where the organization policy `iam.disableServiceAccountKeyCreation` is on. For the Pane project (`pane-pwa-preview`) the sender account already exists and has the Firebase Cloud Messaging API Admin role. Each operator needs two things:

```bash
SENDER=pane-push-sender@pane-pwa-preview.iam.gserviceaccount.com
# Once, by a project owner: let this operator mint tokens for the sender, and nothing else.
gcloud iam service-accounts add-iam-policy-binding "$SENDER" --project pane-pwa-preview \
  --member=user:you@example.com --role=roles/iam.serviceAccountTokenCreator
# On the host machine, as that operator: writes ~/.config/gcloud/application_default_credentials.json
gcloud auth application-default login
```

Then set these in the host service environment:

```bash
PANE_FCM_IMPERSONATE_SERVICE_ACCOUNT=pane-push-sender@pane-pwa-preview.iam.gserviceaccount.com PANE_FCM_PROJECT_ID=pane-pwa-preview
```

For each send, the host exchanges the refresh token from that login for a user access token, then calls the IAM Credentials API `generateAccessToken` for the sender with the `firebase.messaging` scope. It sends the message with that one-hour token. The login file is read from `GOOGLE_APPLICATION_CREDENTIALS` if that is set, otherwise from gcloud's default location. It must be an `authorized_user` login. Revoking the Token Creator binding, or running `gcloud auth application-default revoke`, stops delivery. Pane reports FCM as not configured when the login file is missing or unreadable.

For your own Firebase project, create a sender service account with `roles/firebasecloudmessaging.admin` on that project. Then grant Token Creator on that service account only, never at the project level.

**Service-account key.** Where key creation is allowed, `PANE_FCM_SERVICE_ACCOUNT_PATH=/secure/path/service-account.json` still works and takes precedence over impersonation.

**Through the relay.** A computer with neither APNs nor FCM keys sends its alerts through the relay it is connected to for [QR pairing](QR_PAIRING.md), which holds the Pane app's keys; the computer builds the same payload and the relay only signs and posts it, at most 60 alerts an hour per computer. The relay sends a phone's alerts only from a computer the phone confirmed: when the phone registers, the relay pushes it a silent grant for that computer, and the Pane app hands the grant back to that computer (`mobile:push-grant`), which sends it with each alert. A grant lasts 30 days, and the computer quietly gets a fresh one while the phone stays paired ([relay protocol](../relay/PROTOCOL.md#alerts)). Keys set on the computer always win.

Do not commit any provider credential. CI gets the Firebase app config from the `PANE_ANDROID_GOOGLE_SERVICES_JSON` secret (see `native/README.md`); that file identifies the app and is not a sending credential.

The app registers with every computer it has saved with full access (a read-only computer sends it no alerts), whether it paired by QR code, connected with a code or from Your Computers over Tailscale, and asks notification permission once, when the first computer reports that it can deliver. Notification setup runs independently of the terminal connection, so permission or provider errors leave remote terminal use available. Registration renewals preserve the installation's alert preferences and deduplication history. OS token registration and each provider network request time out after 15 seconds.

Push-state writes merge with the latest host configuration inside the serialized config-write queue, so they cannot restore a concurrently revoked pairing. Hosts without registered mobile clients do not persist push state on every agent transition.

Agent panels send alerts. A plain shell sends one only when a program in it reports its own blocked state ([Program status](PROGRAM_STATUS.md)), at most once a minute per tab. The name is the Session's for a Session's orchestrator, "<Session> › <Pane>" for a Pane associated with a Session, and the Pane's otherwise. A newly blocked agent sends "<name> is blocked" at once, or once the person is away ([below](#when-an-alert-waits)). A finished turn sends "<name> needs your attention" only for a turn a person started and only once: input ending in Enter through `terminal:input` (desktop, phone, remote web) or `runpane panels submit|input --source user` arms the panel, and the next finished turn disarms it. Turns an agent starts by itself (watchers, timers, `runpane` input without `--source user`) finish silently. A turn counts as finished when the agent showed its own working signal (title spinner or working chrome) and then stayed idle for 10 s; terminal output alone, such as typing or a redraw, never counts. Each Pane has one APNs collapse id and one FCM `tag`, so a newer alert replaces the older one. iOS stacks alerts by `thread-id`, the Session's workspace pane id (`sessionPaneId` in the payload) or the Pane's own id. Opening a Pane in the app removes its delivered alerts, and opening a Session also removes its workers'; Notify question alerts stay until the question is answered. Every send logs `[Pane mobile push]` with the platform, the kind and, on failure, the provider's status and reason. Tap metadata contains the client-local saved connection ID (including its host label, URL, and token suffix) and pane/panel IDs; no terminal output or full bearer token is sent. A tap is held in encrypted native storage until saved connections load, then reconnects only to the matching saved connection, including when switching panels inside the selected pane. An unknown/deleted connection or pane produces an error without connecting to an unrecognized host. Push commands derive client identity from the authenticated request, ignoring caller-supplied identity arguments: a paired client's id, or `tailnet:<login>` when the phone reaches the computer over Tailscale Serve as the computer's owner. Another Tailscale user the computer lets in is refused with `ERR_MOBILE_PUSH_OWNER_REQUIRED`. A host with no live registration logs `[Pane mobile push] No phone is registered for alerts on this computer` when a Notify question opens.

### When an alert waits

A phone's visible alerts (blocked, finished, approval, updated approval) wait while the person is active, unless that phone turned off **Only when I'm away from my computer** (Settings › Notifications in the Pane app; `onlyWhenAway` on its registration, on when absent). Silent pushes never wait.

- **Active** means either of these, on any device the sending computer hears from (`main/src/daemon/personPresence.ts`): a computer running the Pane app, unlocked, with a key or the mouse used in any app in the last 30 seconds; or the Pane app in front on a phone or tablet showing this computer.
- **Away** is 30 seconds without input on all of them, or at once when a computer locks, sleeps or quits Pane. A dropped connection gets 5 seconds to come back. A computer that said nothing for 25 seconds, and one too old to say anything, is away. A headless Pane is never active itself.
- **How it hears**: a computer reads its own idle time every 5 seconds (`main/src/services/personActivity.ts`) and tells the person's computers it is connected to "active" or "away", nothing else (`presence:active`), on every change and every 10 seconds while active. It works whichever of the two saved the other: a command to a computer this one saved, an event on the stream of one that saved this one. A computer speaks only for itself and never passes on what it heard. A phone's open event stream is the phone's signal, because the app closes it in the background. It counts for 60 seconds, since a phone that lost its network can look connected for many minutes, and for 60 more each time the app sends something only a screen in front sends: a shown terminal announces itself every 20 seconds. A phone left untouched on another screen for a minute no longer counts, so an alert may come while Pane is open on it. A phone's new connection replaces its older ones. Only the owner's devices and devices paired with full access count, and never a computer with **This is my computer** turned off (over Tailscale it is known by its install id; while that isn't known yet, no computer without a link counts), a Read only device, a teammate or an agent's connection.
- **On leaving**, each phone gets one alert: the alert itself when one is held, else "4 things need you" with the first three. Anything answered, unblocked, typed to or closed meanwhile is dropped, and so is a finish in a Pane the person opened since. A finish they only watched, touching nothing in that Pane, still alerts. An alert that went out isn't sent again when the person comes back and leaves. One that could not be sent is tried again after 30 seconds, 1 minute and 2 minutes while they are still away, then the next time they leave.
- **After a restart or a wake**, a computer listens for 30 seconds before it calls silence away. What was held is still sent: an approval not yet pushed, a tab that blocks again, and finished tabs (`heldFinished` in the host's push settings).

A computer alerts only for its own agents and approvals, so two computers never send for the same one.

**Widget updates.** A phone that has a Pane widget placed, Pane on its Apple Watch, or the Live Activity board on (in a build that can show one) says so when it registers (`widgets: true`). When an agent's state changes or a question opens or closes, the host sends that phone a silent push that carries only an event id and the phone's profile id for this computer: `aps: {"content-available": 1}` with `apns-push-type: background` on iPhone, a data-only message at normal priority on Android. The app wakes in the background, reads its computers and rewrites the widgets' snapshot. Each phone gets at most one every 20 minutes from a computer (`WIDGET_NUDGE_MS`); a change inside that time waits and is sent as one push when it ends, and a phone no change is waiting for is sent nothing. Blocked, finished and question alerts to an iPhone carry `content-available: 1` too, wake the app the same way: the alert is that phone's push for the change, and its 20 minutes start again. An alert to an Android phone does not run the app, so that phone gets the silent push after it. Apple's [guidance for background pushes](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app) is no more than two or three an hour, at low priority and with no promise of delivery; neither system wakes an app the person swiped away. A phone with none of those gets none; one that removes its last widget keeps getting them until Pane is next opened, because the phone registers again only then.

**Notify questions.** A Notify question sends one alert to each phone with Needs Input on as it arrives, or once the person is away if it still waits ([When an alert waits](#when-an-alert-waits)); answering it, closing it or turning Approvals off first cancels the alert ([Alerts](PANE_NOTIFY.md#alerts)). The alert reads the card's headline as its title, who asked (the Pane's name, the folder's outside Pane) as the subtitle, and the subhead as its text, from `compactText` (`shared/approvalCompact.ts`); a card with no buttons ends its text with the Open label. APNs alerts carry `notifyId`, `notifyUi` and a category: `pane.notify.approve`, `pane.notify.ask`, or `pane.notify.options` with `notifyChoices` (the choices' button words, recommended first) and `mutable-content: 1` for 1 to 3 choices. Android data messages carry who asked as `notifySubtitle`; through a relay too old for it, the alert goes again without that line. A registration from Pane app 1.1+ (`notifyButtons: true`) gets Android data-only messages instead, and the app draws the alert with its buttons. An alert's `eventId` ends with the question's version when it was raised (`notify:<id>:ask:<n>:v<version>`), which a button's answer sends back, so the host refuses a press on an alert whose question its asker has since updated; the version rides in `eventId` because the relay passes only the fields it lists. When the question is answered elsewhere, the host sends a silent clear (`notifyClear`); older Android builds get the system alert and no clear. The phone answers from the alert's buttons through `notify:remote-command`, with the token from its secure storage, also from the lock screen and while the app isn't running. The app side, its iPhone notification service extension and how to test them are in `native/README.md` (Notify questions). Phones get this only from a new app build: the change is native, so it does not reach installed builds over the air.

The Expo app in `native/` registers the raw APNs/FCM device token, not an Expo push token, and routes taps and `pane-remote://` / `pane://pane/…` links as described in `native/README.md` (Notifications and links).

**Home-screen widgets.** The Expo app has three widgets on Android and iPhone (Recent Panes, Needs you, Status board), drawn from one snapshot the app saves on the phone; see `native/README.md` (Home-screen widgets). The host's part is `mobile:status-history`: Pane records its own status in five-minute slots (`main/src/services/statusHistory.ts`, saved as `status-history.json` in the data folder) and the channel returns the last two hours as 24 letters (`shared/types/statusHistory.ts`): `b` an agent needed the person, `w` working, `d` an agent finished, `i` idle, `o` Pane was not running or the computer slept. It is a read that carries no names, so a device paired Read only may call it. Phones get the widgets only from a build with runtime 1.8 or newer. From runtime 1.10 the iPhone widget extension reads the computers itself while Pane is closed, with the same reads the app makes and no change on the host; see `native/README.md` (The iPhone widgets refresh themselves).

Provider credentials, Apple signing, Firebase setup, and physical-device delivery cannot be validated by this repository alone. In Apple Developer, create an App ID matching the final bundle ID, enable Push Notifications, create App IDs for the widget extension (`com.dcouple.pane.mobile.widgets`), the Apple Watch app (`com.dcouple.pane.mobile.watch`) and its complications (`com.dcouple.pane.mobile.watch.widgets`), enable App Groups on all four with the group `group.com.dcouple.pane.mobile`, create an APNs auth key, and configure an App Store Connect record/signing team before TestFlight upload. In Google Play/Firebase, create the Android app and give the host a sender identity as described above. iOS Simulator builds do not prove APNs delivery; A Google Play system image in the Android emulator does receive real FCM messages, so the Android path can be checked end to end without a device. Missing host delivery configuration produces an actionable registration error while ordinary remote terminal use continues.

## iOS releases

iPhone releases of the Expo app in `native/` come from the `Native iOS TestFlight` workflow (`.github/workflows/native-testflight.yml`), on a GitHub-hosted Mac. Nobody builds on their own Mac, and nobody needs to open App Store Connect to send a build to testers or to the App Store.

**Lanes.** A manual run picks how far the build goes with its `lane` input:

| Lane | What it does |
| --- | --- |
| `build-only` (the default) | Builds an unsigned archive and uploads nothing, on any branch, by anyone. It uses no key and proves the app still builds. |
| `internal` | Builds the tip of `main`, signs it, uploads it to TestFlight, waits for App Store Connect to process it, sets What to Test and adds it to the internal beta groups that don't get every build automatically. |
| `external` | Everything `internal` does, then adds the build to the external beta groups and submits it for Beta App Review. |
| `app-store` | Builds, signs and uploads like `internal`, then submits the build for App Review; Apple's approval releases it to the public. It skips the tester groups. See App Store below. |

Three more inputs apply to every lane but `build-only`:

- `build`: the number of a build already in TestFlight. The lane takes that build on without building, so what you tested is what goes out, and the run finishes in minutes. Empty: build the tip of `main`.
- `notes`: What to Test, or on `app-store` the What's New shown on the App Store, used as written. Empty: the changes to the phone app since the previous TestFlight build; for a build made earlier, what it already says; on `app-store`, what the version already says.
- `dry_run`: reads from App Store Connect and lists in the run's summary what the lane would do, to `build` or to the newest build. It builds nothing and changes nothing.

```bash
gh workflow run native-testflight.yml --ref main -f lane=internal                         # new build to internal testers
gh workflow run native-testflight.yml --ref main -f lane=external -f build=31             # send build 31 on to external testers
gh workflow run native-testflight.yml --ref main -f lane=external -f notes='Try the new widget'
gh workflow run native-testflight.yml --ref main -f lane=external -f dry_run=true         # what would happen
gh workflow run native-testflight.yml --ref main -f lane=app-store -f build=31 -f notes='Widgets refresh themselves.'   # build 31 to App Review
gh workflow run native-testflight.yml --ref my-branch                                     # unsigned archive of a branch
```

**Who can ship.** Only `parsakhaz`. Every job that reads the App Store Connect key runs in the `ios-testflight` environment or, for the `app-store` lane, in `ios-app-store`. Both are limited to `main`, have `parsakhaz` as their required reviewer and do not let administrators bypass that. They hold the same key; the second name makes a public release unmistakable in the approval prompt. So a run of `internal`, `external` or `app-store`, and a push to `main` that uploads, stops at "Waiting for review" until they approve it (on the run's page, in the GitHub phone app, or with `gh`); until then no step that reads a secret starts. A run has one such job, so it asks once. The run's title names the lane, the build and who started it, and the `Plan the run` job's summary says what the approval is for, including the app version; read both before approving a run you didn't start, because the approval prompt shows no diff. A workflow edited on another branch, or a pull request, can name the environment but GitHub refuses it there.

The workflow also refuses a manual run of any of those lanes that anyone else started or re-ran, in its first job and before anyone is asked to approve (`RELEASERS` at the top of the workflow, checked by `scripts/ci-ios-release-plan.mjs`). That check is a courtesy: it is a line anyone who can push may edit. The environment is the lock. An organization owner can still change an environment's rules; that shows in the organization's audit log.

**After a native merge.** A push to `main` that touches `native/`, `pnpm-lock.yaml` or `scripts/ci-native-fingerprint.sh` first compares the commit before the push with the new one, using the Expo iOS fingerprint (`native/fingerprint.config.js`, the one the `Native Runtime` PR check compares), `runtimeVersion` and `version` in `native/app.json`. When any of the three changed, it starts the `external` lane by itself, which waits for approval like any other run; nothing is built or uploaded until then. Otherwise the push is JavaScript only, ships over the air through `Native OTA Updates`, and the Mac job is skipped. When the comparison itself fails (a registry timeout, a base commit gone after a force-push), it starts the lane. A native change already bumps `runtimeVersion` (the `Native Runtime` check requires it), and after one, over-the-air updates stop reaching phones until the new store build is installed, so approve that run soon after the merge.

**What a lane does to the build.** `scripts/ci-asc-testflight.mjs` waits up to 30 minutes for App Store Connect to finish processing the build, then:

1. Sets its What to Test (en-US), which testers read. From `notes` when given, exactly as written. Otherwise a line naming the app's version and build as a new build to try, then "Changes since build N:" and one line per pull request merged on `main` since the previous TestFlight build that changed the phone app (`native/`, tests aside), by its title and number. CI, test, refactor and build-number changes are left out, and so is the bookkeeping in a title's brackets (runtime, plan and review codes), so write a pull request's title for the person who will use the change. A build made earlier keeps what it says unless `notes` is given.

   Which commit a build was made from is not in the notes. After an upload the `Tag the build's commit` job pushes the tag `testflight/<build number>` on that commit, and the next run starts its list there. Builds from before the tags named their commit in a last line, "Built from <commit>.", which is still read. When none of the last 10 builds has a tag or that line (builds uploaded by hand have neither), the list is headed "Recent changes" and covers the last 14 days.
2. Adds it to the internal beta groups. A group that gets every build automatically needs nothing and is named in the summary; the others get the build added. To limit the groups, set the repository variable `TESTFLIGHT_INTERNAL_GROUPS` to comma-separated names.
3. On `external`: adds it to every external beta group (or those named in `TESTFLIGHT_EXTERNAL_GROUPS`) and submits it for Beta App Review. A build of a version Apple has already approved is usually available at once; the first build of a new version waits for Apple's review.

The summary ends with where the build stands: its groups and its internal and external states. An "already submitted", "already approved" or "already in the group" answer counts as done only once the build's own review state or groups confirm it. A group named in the wrong variable is skipped with a warning. While it waits, a dropped connection or a 5xx, 401, 408 or 429 answer is tried again with growing pauses. Whatever else App Store Connect refuses (an agreement the Account Holder has not accepted, missing Test Information, another build of the version still in review, a build still processing after 30 minutes) leaves the run green with a warning and a line in the run's summary saying what to do; once it is fixed, run the same lane with `build` set to that number, which retries without building. A `build` number App Store Connect does not have ends at once with a warning. To check a run, read its summary, then the build's Groups in App Store Connect › TestFlight.

**App Store.** The `app-store` lane (`scripts/ci-asc-app-store.mjs`) takes a processed build to App Review; it does not need external testing first. It reads the app version the build belongs to from App Store Connect, then:

1. Finds the App Store version record of that version, or creates it. App Store Connect keeps one version in preparation at a time, so a record being prepared under another version number becomes this one.
2. Sets it to release automatically as soon as Apple approves it. An approved version can't be held back for a date.
3. Sets What's New, in every language of the version, from `notes`. Without `notes` the version keeps the text it has; an update with no text at all is refused, because pull request titles are not written for the store. The app's first version has no What's New.
4. Attaches the build and submits the version for App Review. The summary ends with the review state, `WAITING_FOR_REVIEW`.

   **After a rejection.** Apple leaves the version `REJECTED` and its review submission `UNRESOLVED_ISSUES`. Fix what Apple named (a new build, notes, or the listing in App Store Connect) and run the lane again: it updates the rejected version, marks it resolved in that submission and submits the submission again, as Resubmit to App Review does in App Store Connect. A sent-back submission that also holds another rejected item, such as an in-app event, is refused; resolve or remove that item in App Store Connect first. So is one in which the version itself is removed or in any state but ready or rejected; cancel that submission in App Store Connect first.

Unlike the TestFlight lanes, anything App Store Connect refuses fails the run, with Apple's reason and what to do: a version that is already live or with Apple (bump `version` in `native/app.json`), a submission Apple already has, an agreement to accept, or something missing from the listing. The lane does not write the listing itself (screenshots, description, App Privacy, age rating); those are filled in once in App Store Connect and carry over to later versions, and Apple names what is missing when it refuses a submission. A dry run can't tell whether the listing is complete, since Apple checks it only on submission. Every refusal that reading App Store Connect can settle (a version that is closed or with Apple, no What's New and no notes, a submission Apple has, a sent-back submission the lane can't resubmit) comes before the lane's first write, so it changes nothing. A failed run's summary first lists what the run did before it stopped (a version renamed or created, What's New set, the build attached), since those changes stay in App Store Connect, then the reason. After fixing a refusal, run the lane again with `build` set to the same number.

**Pull requests.** A pull request that changes the workflow, `scripts/ci-asc-build-number.mjs`, `scripts/ci-asc-key-check.mjs`, `scripts/ci-asc-testflight.mjs`, `scripts/ci-asc-app-store.mjs` or `scripts/ci-ios-release-plan.mjs` runs the unsigned build, with no environment and no key.

**Build numbers.** Each upload asks App Store Connect for the highest build number of the app, across versions, and uses one more, or one past `ios.buildNumber` in `app.json` if that is higher. A build uploaded by hand from Xcode before the run starts is counted. One uploaded while a run is building (about 20 minutes) can take the same number; Apple then rejects the run's upload, and running the workflow again picks a new number. The number is written into `app.json` on the runner only; the repository's `ios.buildNumber` is not bumped, and does not need to be. To ship a new version, change `version` in `app.json`, which also starts the `external` lane. Once a version is approved for the App Store, App Store Connect takes no more builds of it, so bump `version` before the next upload.

**One at a time.** Uploads from `main` share one queue: a newer run waits for a running upload rather than cancelling it. GitHub keeps only the newest waiting run, and every upload checks out the tip of `main` when it starts, not the commit that queued it or the one it was approved at, so the last upload carries the newest code and an older commit is never uploaded after a newer one. A push whose build failed is not retried by later JavaScript-only pushes; run the `external` lane by hand on `main`. Reject or cancel a waiting run you don't mean to ship.

**Secrets.** The App Store Connect key goes in the GitHub environments **`ios-testflight`** and **`ios-app-store`** (Settings › Environments), the same three secrets in each, never in repository secrets. Their deployment branches are limited to `main`, so a workflow edited on another branch can't read the key, and their required reviewer must approve each job that uses one (see Who can ship). Unsigned builds run without it. Secrets are read by name only and never printed.

| Secret | Where | What it holds |
| --- | --- | --- |
| `ASC_KEY_ID` | `ios-testflight` and `ios-app-store` environments | The App Store Connect API key's Key ID |
| `ASC_ISSUER_ID` | `ios-testflight` and `ios-app-store` environments | The Issuer ID shown above the keys in App Store Connect › Users and Access › Integrations |
| `ASC_KEY_P8` | `ios-testflight` and `ios-app-store` environments | The key's `.p8` file, base64-encoded |
| `APPLE_TEAM_ID` | repository (already set for macOS signing) | The team that owns `com.dcouple.pane.mobile`, `FBM5YSF467` |

Once, a maintainer creates each environment limited to `main` with its required reviewer, then adds the three secrets; the commands below are for `ios-testflight`, and `ios-app-store` takes the same ones under its own name. `91623162` is the id of the `parsakhaz` account (`gh api users/parsakhaz --jq .id`); `prevent_self_review` is off so they can approve a run they started, and `can_admins_bypass` is off so no administrator can skip the approval.

```bash
repo=greenfield-inc/Pane
gh api -X PUT "repos/$repo/environments/ios-testflight" --input - <<'EOF'
{"reviewers":[{"type":"User","id":91623162}],
 "prevent_self_review":false,"can_admins_bypass":false,
 "deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
EOF
gh api -X POST "repos/$repo/environments/ios-testflight/deployment-branch-policies" -f name=main -f type=branch
gh secret set ASC_KEY_ID --env ios-testflight -R "$repo"       # prompts for the value
gh secret set ASC_ISSUER_ID --env ios-testflight -R "$repo"
base64 -i AuthKey_<KEY_ID>.p8 | gh secret set ASC_KEY_P8 --env ios-testflight -R "$repo"
gh secret list --env ios-testflight -R "$repo"
gh api "repos/$repo/environments/ios-testflight" --jq '{can_admins_bypass, reviewers: [.protection_rules[] | select(.type == "required_reviewers") | .reviewers[].reviewer.login]}'
```

The key is also kept in Pane secrets (project `pane`), so the second environment can be filled without typing or printing a value:

```bash
for n in ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_P8; do
  runpane secrets exec --project pane --only "$n" -- \
    sh -c "printf %s \"\$$n\" | gh secret set $n --env ios-app-store -R $repo"
done
```

If a run names an environment before it exists, GitHub creates it with no branch limit and no reviewer; set both before adding the secrets.

Create a **team** key (not an individual one) with the **Admin** role: automatic signing creates certificates, App IDs and provisioning profiles, including those of the widget extension, the Apple Watch app and its complications, and signs for distribution with Apple's cloud-managed certificate, which needs Admin. Missing secrets stop a run in the first step of the job that needs them, with an error naming each one and where it goes, before the Mac builds anything. Scripts read the key from their environment. xcodebuild takes it only as a file, so a step that only writes that file, into the runner's temporary folder outside the checkout, runs just before Archive, and a step right after the upload deletes it, whether the run failed or not: `expo prebuild` and `pod install` run with no key on disk. The archive's own build-phase scripts do run while the file exists, since cloud signing needs it there. No step that runs xcodebuild has the key's text in its environment, because xcodebuild turns its environment into build settings that Run Script phases print into the log; Archive also drops the key and issuer IDs once they are in its arguments. No step of a job that reads the key uploads an artifact, because artifacts of this public repository are public and never masked. `scripts/ci-asc-key-check.mjs` (run by `Type Check and Lint`) parses every workflow and fails CI when a step's own, job or workflow `env:` holds `ASC_KEY_P8` and its `run:` script calls xcodebuild, when a job that reads `ASC_KEY_P8` uploads an artifact, when a step writes an `ASC_*` value or the key file's path into `$GITHUB_ENV`, or when a job parses to no steps. It reads only what a step says directly, so it can't see xcodebuild started from a script file or a composite action, or the key under a secret of another name; keep the key out of those by hand.

**When signing fails.** Every run is a new Mac, so Xcode may create a new Apple Development certificate for it. If a run fails with "already has an Apple Development signing certificate for this machine, but its private key is not installed" or reaches the team's certificate limit, revoke the stale Apple Development certificates Xcode created in Certificates, Identifiers & Profiles and run again. When the archive step fails, its errors and the last 200 lines of the log are printed in the step's output, where GitHub masks secrets; the full log is not kept as an artifact (see Secrets). A failed signing or upload step logs in the step's own output.
