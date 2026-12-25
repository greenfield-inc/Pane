# Pane runbook

How Pane ships and what runs outside a developer's machine. Pane has no
production database: the desktop app keeps its data on each user's machine.
The things that ship are installers, two CLI packages, a preview build of the
Remote PWA, over-the-air updates for the phone app, and three relays that give
each computer its `runpane.net` address for QR pairing.

## Surfaces

| Surface | Workflow | Trigger | What it does |
| --- | --- | --- | --- |
| Stable release | `Build & Release` (`.github/workflows/build.yml`) | `v*` tag push | Builds macOS, Linux and Windows installers, publishes the GitHub release, uploads `SHA256SUMS.txt` and the `pane-relay` binaries, pushes the relay image `ghcr.io/greenfield-inc/pane-relay`, publishes `runpane` to npm and PyPI, and notifies the website repo |
| Release build check | `Build & Release` | push to the `release` branch | Builds the same installers as artifacts; publishes nothing |
| Release recovery | `Build & Release` | manual, with `release_tag` and `publish` | Rebuilds and republishes an existing tag |
| Nightly / canary | `Nightly / Canary Release` (`nightly-release.yml`) | manual, with `channel` and `source_ref` | Publishes a GitHub prerelease that is not marked Latest and has no update metadata, so auto-update never moves stable users onto it |
| Remote PWA preview | `Deploy Remote PWA Preview` (`deploy-remote-pwa-preview.yml`) | push to `main` or `nightly` | Builds `frontend`, pushes an image to Google Artifact Registry, and deploys it to Cloud Run |
| Phone app updates | `Native OTA Updates` (`native-updates.yml`) | push to `main` touching `native/`, `shared/`, `pnpm-lock.yaml` or `deploy/native-updates/`; manual on `main` | Exports the phone app's JavaScript, writes one update manifest per platform, and deploys it to the Cloud Run service `pane-native-updates`. On pull requests it builds and smoke-tests the image without deploying |
| Native runtime check | `Native Runtime` (`native-runtime.yml`) | pull requests that touch `native/` or `pnpm-lock.yaml` | Labels the PR `ota` (reaches phones over the air) or `native-change` (needs a store build) and says which in the job summary. Fails when the phone app's native code changed without a `runtimeVersion` bump, or when another open PR bumps to the same version |
| Android build check | `Native Android Build` (`native-android.yml`) | pull requests and pushes to `main` whose Expo Android fingerprint changed, or that change the workflow; weekly; manual | Builds the Android dev client APK with the Firebase config. Pull requests build `arm64-v8a` only; pushes to `main`, the weekly run and manual runs build all four ABIs, one job per ABI |
| Android APK | `Native Android APK` (`native-apk.yml`) | manual only, with `publish` | Builds the phone app's release APK as an artifact; with `publish`, on `main`, signs it with the upload key and uploads it to the `android-latest` pre-release. See [Android APK](#android-apk) |
| iOS TestFlight | `Native iOS TestFlight` (`native-testflight.yml`) | manual, with a `lane`; push to `main` whose Expo iOS fingerprint, `runtimeVersion` or app `version` changed; pull requests that change the workflow, `scripts/ci-asc-build-number.mjs`, `scripts/ci-asc-key-check.mjs`, `scripts/ci-asc-testflight.mjs`, `scripts/ci-asc-app-store.mjs` or `scripts/ci-ios-release-plan.mjs` | Builds the phone app on a GitHub-hosted Mac. The `internal`, `external` and `app-store` lanes (and a push, which runs `external`) run on `main` only and wait for `parsakhaz` to approve the run in the `ios-testflight` environment (`ios-app-store` for `app-store`); then they sign the build with the App Store Connect API key and upload it to TestFlight. `internal` adds it to the internal beta groups, `external` also to the external groups and Beta App Review, and `app-store` submits it for App Review, to be released when Apple approves. With `build`, a lane takes a build already in TestFlight without building; with `dry_run`, it changes nothing. The `build-only` lane, and pull requests, build an unsigned archive only. See [iOS releases](docs/NATIVE_MOBILE.md#ios-releases) |
| Relays | `Deploy Pane relays` (`relay-deploy.yml`) | manual only | Builds `relay/`, pushes the image to Google Artifact Registry, and creates or updates the three relay VMs; see [relay/deploy/RUNBOOK.md](relay/deploy/RUNBOOK.md) |
| Website notification | `Notify website on release` (`notify-website.yml`) | manual only | Re-sends the release event to the website repo; tag releases already do this from `Build & Release` |
| PR checks | `Code Quality` (`quality.yml`) | pull requests and pushes to `main` | Typecheck, lint, markdown link check, runpane contract drift check, unit tests on Linux and Windows (plus the native, glasses and mobile apps), the runpane wrapper matrix, the Playwright browser and Electron suites, and a check that every test file runs in one of them |
| React review | `React Doctor` (`react-doctor.yml`) | pull requests that touch `frontend/` | Comments on new React findings; advisory, never blocks |
| Traffic snapshot | `GitHub traffic → PostHog` (`traffic-snapshot.yml`) | daily 06:00 UTC | Copies GitHub traffic and release download counts into PostHog |

## Stable release

Releases are cut with `scripts/release.js`. It refuses to run unless:

- the worktree is clean;
- `HEAD` matches `origin/main`;
- for `patch`, `minor` and `major`, `package.json` matches the latest `v*` tag;
- the version in `packages/runpane/package.json`,
  `packages/runpane-py/pyproject.toml` and
  `packages/runpane-py/src/runpane/__init__.py` matches the root version;
- the tag doesn't already exist locally or on `origin`.

Release from a detached copy of `origin/main`, so no local work can slip into
the release commit:

```bash
git fetch origin main --tags
git checkout --detach origin/main
pnpm install

pnpm typecheck
pnpm lint
pnpm run check:runpane-package-versions
pnpm run test:runpane-contract
pnpm run test:runpane-package-smoke
pnpm test:ci:minimal

pnpm run release patch      # or minor, major, or an explicit version such as 2.5.0
```

Two PRs that each pass CI can still break `main` together, so run the typecheck
on the merged `main`, as above, rather than trusting the PR runs.

The script syncs the package versions, commits `release: vX.Y.Z`, tags it, pushes
`HEAD:main` and then pushes the tag. If `package.json` and the latest tag
disagree, it refuses an inferred bump; pass an explicit version instead. If the
release commit fails, nothing is tagged or pushed: fix the cause, restore the
worktree and run it again.

### What the tag runs

macOS arm64 and x64 build, sign and notarize in separate jobs
(`build:mac:arm64`, `build:mac:x64`) and never publish. The `publish` job merges
their two `latest-mac.yml` files with `scripts/merge-mac-latest.js` into the
single file a two-arch build writes, and uploads the macOS assets.
Linux x64 and ARM64 packages build separately on native x64 and ARM64 runners.
The packaged SQLite ELF architecture must match the target before either format
can upload; a host x64 SQLite binary cannot ship inside an ARM64 app. Use
`release:linux:x64` or `release:linux:arm64` on the matching native host for
manual builds. The generic multi-architecture command does not provide a
cross-compiler or bypass this guard.
Nightly and canary builds use the same native runner split and architecture
commands, so their artifacts pass the same packaging guard.
The x64 jobs set `CFLAGS`/`CXXFLAGS` to `-march=x86-64 -mtune=generic`, because
the Ubuntu 26.04 runner's GCC defaults to x86-64-v3 (AVX2). Before an x64
package uploads, `scripts/after-pack.js` disassembles every native module built
from source and fails if one uses AVX, BMI, MOVBE, LZCNT or POPCNT instructions
outside SQLite's runtime-dispatched AEGIS cipher code, since those crash older
CPUs with SIGILL. It also fails if objdump prints no instructions for a module.

Every installer carries `pane-direct`, the Rust helper for direct paths to linked
computers (`direct/`). `scripts/after-pack.js` builds it in release mode for each
packaged platform and arch (`scripts/build-pane-direct.js`, which adds the Rust
target with rustup) and copies it into the app's resources folder, where main
finds it. A universal macOS app merges the two copies. Every packaging job
installs the stable Rust toolchain first, and CI fails without it. The pull
request package checks (`windows-arm64-build.yml`, `linux-package-build.yml`)
reuse a helper an earlier run built from the same source, with the same Rust
version and runner image (`.github/actions/pane-direct-cache`);
`pane-direct-cache.yml` builds it on `main`. Releases always compile it. A local
package build without cargo warns and leaves the helper out, so its linked
computers connect through the relay only.

```
build (macOS arm64,   ─┐
  macOS x64, Linux)    │                        ┌─ notify-website
                       ├─ publish ──────────────┼─ homebrew (after packaging)
build-windows (x64,  ──┘                        ├─ publish-npm   ┐
  arm64)  build-relay ─ validate-runpane-packages ┴─ publish-pypi  ┘
          build-relay ─ relay-image
```

`publish` also needs `build-relay`.

`publish` merges the macOS and Windows updater files, computes
`SHA256SUMS.txt` and `continuity.json`, uploads them with the macOS and
Windows installers, and publishes the draft release. It also uploads each
`pane-relay` binary as `pane-relay-<platform>-<arch>` (`.exe` on Windows) with
`pane-relay-sha256.txt`; `runpane relay` downloads and checks these when npm
has no relay package for it. It also attaches `relay/compose.yaml` with the
image pinned to that release, which the self-hosted relay guide downloads. `publish-npm` and `publish-pypi` each need both `publish` and
`validate-runpane-packages`.

`build-relay` builds `pane-relay` (`relay/`) for each platform `runpane relay`
supports; Linux binaries link musl statically. `validate-runpane-packages`
packs each `@pane/relay-<platform>-<arch>` package without publishing and
runs `runpane relay` on the Linux binary. `publish-npm` publishes those six
packages first, skipping any this version already has, then lists the ones npm
has as runpane's `optionalDependencies` and publishes runpane
(`scripts/runpane-relay-packages.js`). A relay package npm refuses is a warning,
not a failed release: runpane still publishes, and `runpane relay` downloads the
binary from the GitHub release instead. The packages need the npm
organisation `pane`, and a trusted publisher (this repository, `build.yml`)
on each package once it exists; the first publish needs `NPM_TOKEN` with
rights on `@pane`.

`relay-image` packs the two static Linux binaries into
`ghcr.io/greenfield-inc/pane-relay` (`relay/release.Dockerfile`) for
linux/amd64 and linux/arm64. Every run starts the amd64 image and checks
`/healthz`; a publishing run pushes it tagged with the version, with the
workflow's `GITHUB_TOKEN`, and a tag push also moves `latest` (a recovery run
of an older tag leaves it). GitHub creates a new container package as
private, so after the first release that pushes it, an organisation owner
opens the package's **Package settings** and sets **Change visibility** to
Public; later pushes keep it public. Until then the self-hosted relay guide
fails at `docker compose up` with `denied`, so make it part of that release.

`publish-release` (`scripts/publish-github-release.sh`) fills an empty draft's
notes from GitHub's generated notes and keeps a hand-written body. Either way it
appends a Download section with one link per installer on that tag, through
`runpane.com/api/download?file=…&v=<tag>&source=gh-release`, so GitHub downloads
are counted like the website's and still land on the exact file. A body that
already has the section (`<!-- pane-download-links -->`) is left alone.
Pane's update dialog shows only the notes above that marker, without HTML
comments.

### Verify

```bash
git fetch origin main --tags
git tag --points-at origin/main
gh run list --limit 10
gh release view vX.Y.Z
npm view runpane version
npm view @pane/relay-linux-x64 version
docker logout ghcr.io; docker manifest inspect ghcr.io/greenfield-inc/pane-relay:X.Y.Z  # public: works signed out
python3 -m pip index versions runpane
```

The release is done when `Build & Release` succeeds for the tag and the GitHub
release is published. A green run can still have skipped Homebrew, so look for
its "Homebrew cask not published" warning. Also check that `Code Quality` and
`Deploy Remote PWA Preview` passed on the release commit.

Auto-update reads `latest-mac.yml`, `latest-linux.yml`,
`latest-linux-arm64.yml` and `latest.yml` from the release, so a published
release reaches existing installs without any further step.

## Package-manager distribution

The tag build pushes the Homebrew cask to `greenfield-inc/homebrew-tap` and
uploads winget manifests in the `packaging-vX.Y.Z` artifact. Verify Homebrew
with `brew info --cask greenfield-inc/tap/pane`. Submit the artifact's `winget/`
folder manually to [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs),
for example with `wingetcreate submit <folder>`.

`scripts/render-packaging.sh` fills the templates in `packaging/` with the
version and installer checksums. A manual `Build & Release` run with `publish`
unchecked builds, renders and audits the cask, uploads the packaging artifact,
runs `publish`'s merge and checksum steps into a `release-metadata-vX.Y.Z`
artifact, and publishes nothing. Its artifacts are kept for one day. Uncheck
`sign` too for a dry run that neither signs nor notarizes:
`gh workflow run build.yml --ref <branch> -f publish=false -f sign=false -f release_tag=v0.0.0-bench`.
A run with `publish` checked always signs, and stops at once if `sign` is
unchecked. Manual runs are named after their choices, for example
`Build & Release v0.0.0-bench (publish=false, sign=false)`.
`HOMEBREW_TAP_TOKEN` permits the cask push. Without it the `homebrew` job still
passes and the release succeeds, but the run shows a "Homebrew cask not
published" warning and the same line in its summary, and the tap keeps the
previous cask. The next release after the secret is set updates the tap. npm
publishes with `--provenance`.

### Claude plugin

Anthropic's plugin directory lists `claude-plugin/` from the `claude-plugin`
branch, which moves only when the plugin needs a new version. Every version
that runs a pinned `npx` package waits for an Anthropic reviewer, so bump it
rarely: the pinned `runpane` hands each call to the installed Pane's newer CLI,
so tool and server fixes reach users without a plugin release.

1. Run `pnpm sync:claude-plugin` after changing either skill or the icon; the
   `claudePlugin.test.ts` main test fails while a copy is stale.
2. To release the plugin, set the `runpane@x.y.z` pin in
   `claude-plugin/.claude-plugin/plugin.json` to a published npm release that
   serves `--toolsets plugin`, raise the plugin's `version`, and run
   `claude plugin validate --strict claude-plugin` (Claude Code 2.1.281 or later).
3. After that change is on `main`, push it to the `claude-plugin` branch, for
   example `git push origin <commit>:refs/heads/claude-plugin`. The directory
   picks it up through its GitHub webhook and holds it for review.

Submitting, the portal's Validate step and its data-handling answers are done
by hand at claude.ai/directory/manage.

### MCP Registry

`packages/runpane/server.json` is runpane's entry in the official MCP Registry,
`io.github.greenfield-inc/runpane`; `package.json` `mcpName` must match it, and
the release sync keeps its version on the release. After the npm release is
out, run the `Publish to MCP Registry` workflow by hand
(`gh workflow run mcp-registry.yml`). It signs in with GitHub OIDC, because the
interactive `mcp-publisher login github` cannot publish to an organization
namespace. Check the listing with
`curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=runpane"`.

## Android APK

`Native Android APK` (`native-apk.yml`) builds the phone app's release APK. It
is manual and separate from the stable release. With `publish` unchecked it
uploads a debug-key artifact. With `publish` checked, on `main`, it also signs
the APK with the upload key and uploads `pane-android.apk` and its SHA-256 to
the `android-latest` pre-release, replacing the files there. The tag stays on
the commit of the first publish; the release notes name the commit of the files.

A test build takes about 6 minutes with its caches and 12 to 17 without. It
restores the Gradle cache that `native-android.yml` saves, and saves three of
its own:

- `pane-direct-arm64-v8a-…`: the compiled `libpane_direct.so`. Its key covers
  `direct/`, its build script and `build.gradle`, the React Native, Expo and
  expo-modules-core versions and generated Gradle settings (which set the NDK
  and minimum Android version), and `RUST_VERSION` and `CARGO_NDK_VERSION` at
  the top of the job. To move to a newer Rust or `cargo-ndk`, change those two.
- `apk-build-…`: Gradle's release build cache entries and ccache. A lockfile
  change starts from the previous entry.
- `apk-metro-…`: Metro's transform cache, used only with the exact lockfile
  and app config it was saved under.

A build with `publish` restores none of the three, so the published APK is
compiled from the commit, and takes as long as a build without caches. A branch run reads the
caches saved on `main` and saves only for its own branch. GitHub drops a cache
nothing has read for 7 days, so the first test build after a quiet week is a
slow one. To force a build from nothing, delete them: `gh cache list --key
pane-direct-`, `--key apk-build-` and `--key apk-metro-`, then
`gh cache delete <key>`.

Once, a maintainer on the Mac that holds the upload key does steps 1 and 2
before the first publish, and step 3 before or after it.

1. Create the `android-release` environment, limit it to `main`, and add
   required reviewers.
2. Save the upload key in it. Publishing signs with the existing upload key
   (alias `pane-upload`, created 2026-11-25), never a new one: phones that
   sideloaded an APK signed with it then install the published APK over it.
   Android refuses an update signed with a different key. The keystore is
   `~/.config/pane-android/pane-upload.jks`, and its password is in the macOS
   Keychain under the service `pane-android-upload`. These commands pipe each
   value straight into GitHub without printing it:

   ```bash
   ghenv=(--env android-release -R greenfield-inc/Pane)
   base64 -i ~/.config/pane-android/pane-upload.jks | gh secret set PANE_ANDROID_KEYSTORE_BASE64 "${ghenv[@]}"
   gh secret set PANE_ANDROID_KEY_ALIAS "${ghenv[@]}" --body pane-upload
   security find-generic-password -s pane-android-upload -w | gh secret set PANE_ANDROID_KEYSTORE_PASSWORD "${ghenv[@]}"
   security find-generic-password -s pane-android-upload -w | gh secret set PANE_ANDROID_KEY_PASSWORD "${ghenv[@]}"
   ```

   A PKCS12 keystore has one password for the store and the key, so both
   password secrets get the same value. If the Keychain holds separate store
   and key entries for that service, add `-a <account>` to pick each one.
   Check the result with `gh secret list --env android-release -R greenfield-inc/Pane`.
3. So that pairing links open the app, add the key's SHA-256 to the relay
   variable `PANE_RELAY_ANDROID_CERT_SHA256`. It is a comma-separated list, so
   append the key and keep any Play signing certificate. Use the Digital Asset
   Links form: uppercase hex pairs joined by colons (`AB:CD:…`). The first
   publish's release notes print it as `App links fingerprint`, and
   `keytool -list -v -keystore ~/.config/pane-android/pane-upload.jks` (needs a
   JDK) prints it as `SHA256:`. The relays read it only on a `relay-deploy.yml` run, which
   only `parsakhaz` can start
   ([relay/deploy/RUNBOOK.md](relay/deploy/RUNBOOK.md)).

To publish: `gh workflow run native-apk.yml --ref main -f publish=true`.

To roll back a JavaScript change, revert it on `main`: the
[over-the-air update](native/README.md#over-the-air-updates) reaches installed
APKs, with no reinstall. Only a native change needs a new APK: fix it on
`main`, publish again, and install the new APK over the old one.

## Bumping the bundled Agent Farm

Pane ships `@greenfieldco/agent-farm`. With Settings › Advanced › *Profiles* on,
it runs it for every chat launch, Session move check and `agent-farm` in its
terminals; with it off, for chat launches on a computer without its own
agent-farm ([docs/CHAT_TABS.md](docs/CHAT_TABS.md#profiles-switch)). To ship a new one:

1. Set the same exact version in `package.json` and `main/package.json`. A release
   younger than a week also needs that exact version in `minimumReleaseAgeExclude`
   in `pnpm-workspace.yaml`. Then run `pnpm install` and `pnpm run generate-notices`,
   and commit `NOTICES` if it changed.
2. Update the pinned version in `main/src/services/agentFarm/bundledAgentFarm.test.ts`
   and run `pnpm --filter main exec vitest run src/services/agentFarm src/services/runpaneShim.test.ts src/services/chatTabs`
   with `PANE_DIR` set to a scratch folder.
3. Check that the bundled greenfield plugin is at least as new as the one the last
   release shipped (`agent-farm plugin list` in a Pane terminal of a dev build).
4. Package once (`pnpm run build:mac:arm64` or your platform's build). Its after-pack
   check (`scripts/verify-chat-adapters.js`) compares every bundled plugin file in
   `app.asar` with `node_modules` and installs greenfield from inside it, and fails
   if packing changed a plugin file. That is why
   `build.removePackageScripts` is `false` in `package.json`: electron-builder
   otherwise strips `scripts` from every packed `package.json`, and Agent Farm
   refuses a plugin whose files no longer match its checksums.

On each computer's next start, Pane reinstalls the bundled plugins in
`<PANE_DIR>/agent-farm`, except any plugin someone edited there: those are kept
and logged as `kept <plugin> because it was changed here`.

## CI

`CI result` is the check branch protection requires. It runs even when the
run is cancelled, and passes only when every `Code Quality` job named in
`scripts/ci-gate.mjs` `EXPECTED_JOBS` succeeded, or a skippable job skipped
with a reason from the manifest that Detect changed areas writes. A job that
fails, is cancelled, is skipped without a reason, or is missing from the
workflow or from `CI result`'s needs fails it, and so does a `Code Quality`
job the list does not name. Add a new job to `EXPECTED_JOBS` and to `CI
result`'s needs in the same change, or to `REPORTED_ONLY_JOBS` with its
reason for a job that reports without gating (the Functional Smoke
(stabilizing) lanes); `scripts/ci-gate.test.mjs` (run by Type Check and Lint,
and by `node --test scripts/ci-gate.test.mjs` locally) checks they match the
workflow. It is the only check a merge waits for; how to merge a pull request
or a stack is in [CONTRIBUTING.md](CONTRIBUTING.md#merging).

On a normal pull request, `node scripts/ci-affected.mjs manifest` selects only
lanes a changed path reaches. The Main Process Tests (five Linux and six
Windows shards) read main, shared, Runpane and frontend code and their other
declared fixtures. The browser (24), WebGL (3), renderer-selection (2) and PWA
lanes cover the renderer and browser specs; Electron's journeys (4), switch
(3), remote (3) and checks (1) cover the desktop build and both groups' code.
Runpane Wrapper covers the wrappers, contracts and bundled docs; Relay Rust
Checks covers `relay/` and `direct/`; Relay Tests also covers main and Runpane.
Quality Checks, Type Check and Lint, Markdown Links and the reported-only
stabilizing jobs always run. `scripts/ci-affected.mjs` has the exact inputs.

An unknown path, root config or lockfile, anything under `scripts/`, a
workflow or shared action, an empty or unreadable diff, or a selection error
runs every lane. So does every event except a normal pull request, including
pushes to `main`, merge groups, manual runs and releases. Renames are diffed
with `--no-renames`, so both old and new paths select their lanes. The same
script's `guard` command (also in `pnpm check:fast`) validates the map against
the gate, workflow and test inventory, and fails on a source read into
another lane or a `LANE_FREE` path that the map does not declare. A path no
lane maps is safe to read because changing it runs everything.

Main Process Tests give each shard about the same seconds of tests, from
`main/src/test/testDurations.json`. When one shard runs much longer than the
rest, record new times from a green run with
`node scripts/record-main-test-durations.mjs --run=<run id>`.

Every test file runs in a CI lane or is listed with its reason.
`node scripts/ci-test-inventory.mjs check` (run by Type Check and Lint) reads
each lane's files from the runner itself (`vitest list`,
`playwright test --list`) or from the job's steps, and fails when a tracked
test file runs in no lane and is not in its `NOT_IN_CI` list, or when a lane
in its `LANES` list no longer matches the workflow. `node
scripts/ci-test-inventory.mjs list` prints every test file with its lanes.

Two budgets keep earlier wins from drifting back. `node
scripts/check-repo-budgets.mjs` (`pnpm check:budgets`, run by Type Check and
Lint and by `pnpm lint`) fails when the authored part of `AGENTS.md` grows
past 55 lines or 3,000 bytes (about 750 tokens at four bytes each; the block
Pane generates is not counted), when `CLAUDE.md` holds more than `@AGENTS.md`,
or when `quality.yml` loses a setting that keeps CI fast: a job's shard count,
`cancel-in-progress`, cache saves on pushes to main only, or the check steps
themselves. `main/src/daemon/nbrWireBench.test.ts` (in Main Process Tests)
fails when the bytes remote access sends for a session load, five pane
switches or a streaming agent grow more than 20% past their baseline. Each
failure names the number to change when the growth is intended.

The browser smoke suite, the chat tab journeys and the Session switch benchmark
each run in shards of about equal time. `scripts/playwright-shard.mjs` lists a
config's tests, gives each the seconds per test its file has in
`scripts/ci-test-durations.json` (a spec the file does not name gets its
`default`), and puts every test in exactly one shard. A shard fails if
Playwright ran fewer tests than its share. To change the number of shards,
edit the job's matrix in `quality.yml`. When the shards drift apart, record the
times again from a green `Code Quality` run on `main` and commit the file:
`node scripts/playwright-shard.mjs record --run=<run id>`.

`node scripts/ci-timings.mjs --since <date> --until <time>` writes
`ci-timings.json`: the wall time (first job start to last job end, attempt 1)
of every successful run of the CI, release and deploy workflows in that window,
annotated with the CI speed PRs each run contains. It reads the API through
`gh` and caches each run's jobs, so a re-run of the same window makes only the
listing calls. `--run <id> --attempt <n>` records a single run attempt
instead: each job's head SHA, runner, and waiting, setup, running and teardown
seconds. `CI result` writes that record to its job summary and log on every
`Code Quality` run.

`CI result` also checks each successful job against
`scripts/ci-budgets.json`. Each phase (waiting, setup, running) and each
budgeted step (Lint, Type check) has a target, the speed the CI plan aims for,
and most have a ceiling. While the file sets `"enforce": false` (as it does
now), a value over its ceiling is a warning, listed in the job summary under a
heading that says it does not fail the run; set `"enforce": true` to make a
measured value over its ceiling fail `CI result`. A value over its target is a
warning in the job summary, and so
is a value that could not be measured: the jobs API did not answer, a step or
phase reported no time, or a job has no budget. Waiting has no ceiling: it
depends on GitHub's runner capacity, not the change. Times come from the jobs
API in whole seconds. Ceilings are 1.3 times the largest value seen in recent
successful runs, rounded up to 10 s. Enforcement is off because slow-runner
periods pass those ceilings with no test failure; recalibrate them on a wider
sample before turning it back on. While it is on, if a run was only slow,
re-run all jobs: re-running `CI result` alone reads the same timings. A new job, or a renamed or new setup step, needs its entry in the
same change; `scripts/ci-timings.test.mjs` (run by Type Check and Lint) checks
the file against `quality.yml`. Lower a ceiling only after real runs show the
job stays under it.

In `Code Quality`, pushes to `main` write two Actions caches that pull
requests only read: Playwright's Chromium (`playwright-*`, keyed on the
image's OS family, arch and `playwright-core` version; saved by browser shard
1) and SQLite built for Electron (`electron-sqlite-*`, keyed on the runner
image, arch, Electron version, module folder and `@electron/rebuild` version;
saved by Functional Smoke (Electron journeys 1/4) after its tests pass). On a hit, pull
requests skip `electron:rebuild`, so a change to that script runs on the next
miss. A pull request that changes one
of those inputs misses once and downloads or builds as before; the next push
to `main` writes the new key. Dependencies install fresh in every job: a
`node_modules` cache saved about 2 s per job on Linux, and its restore breaks
pnpm's junctions on Windows. To drop a bad entry, delete it with
`gh cache delete <key>`; the next push to `main` writes it again.

### Merge queue

`Code Quality` also runs on the merge queue's `merge_group` events, so the
queue can hold every merge to `main` until every `Code Quality` job passes on
the exact merge commit. In a merge group, Detect changed areas diffs no paths
and its manifest skips nothing, so every job runs. That covers every lane in
`scripts/ci-test-inventory.mjs` except the Linux package build's packaged-app
tests, which run in `linux-package-build.yml` on pull requests that touch
packaging, and the files its `NOT_IN_CI` list names. No release or
deploy workflow runs: their push triggers name `main`, `nightly`, `release` or
tags, never the queue's `gh-readonly-queue/main/*` branches. `CI result` is a
`Code Quality` job and the only required check, so no other workflow needs the
trigger.

The queue is off until a repository admin turns it on for `main` (Settings ›
Rules › Rulesets, or the branch protection rule):

1. Turn on **Require merge queue**.
2. Choose its merge method. The queue merges every pull request the same way.
   A stack ([CONTRIBUTING.md](CONTRIBUTING.md#merging)) needs **Merge commit**,
   so with that choice single pull requests stop being squash-merged. Choosing
   **Squash** keeps single pull requests as they are but breaks the stack
   steps.
3. Keep `CI result` as the only required check. Set the status check timeout
   above a full run (`main` runs take about 11 minutes at p95), for example 30
   minutes.
4. Keep **Only merge non-failing pull requests** on, and remove the bypasses
   that let anyone merge around the queue.

Once it is on, merging a pull request adds it to the queue
(`gh pr merge <number>` does this too). GitHub builds a merge group of `main`
plus the queued pull requests, and `Code Quality` runs on it. A group whose
`CI result` fails is not merged, and its pull requests leave the queue. Pushes
to `main` still run `Code Quality` as before.

## Recovery and rollback

- **Never retag a version.** To undo a bad release, fix `main` and cut a new
  patch. Auto-update moves users to the newest release. Leave the broken
  tag and release in place unless the maintainers decide to remove them.
- **A publish job failed:** run `Build & Release` manually with
  `release_tag=vX.Y.Z` and `publish=true`.
- **The website wasn't notified:** run `Notify website on release` manually.
- **Bad Remote PWA preview:** push a fix to `main`. Shifting Cloud Run traffic
  back to an earlier revision
  (`gcloud run services update-traffic <service> --to-revisions <revision>=100`)
  should also work, but it is unverified: nobody has done it for this service yet.
- **Bad phone app update:** revert the change on `main`. The revert publishes
  a newer update, and phones run it after their next launch and restart (or
  **Restart to update** in Settings). A Cloud Run traffic rollback does not
  reach phones: they load only an update newer than the one they run. An
  update that crashes before its first screen is undone on the phone by
  itself, which falls back to the last update that launched. See
  [Over-the-air updates](native/README.md#over-the-air-updates).

## Nightly and canary builds

Run `Nightly / Canary Release` from the Actions tab. Choose `nightly` or
`canary` and a branch, tag or SHA (`main` by default). The result is a GitHub
prerelease for manual testing; stable users never receive it. Check
`dry_run` to build every package without creating the tag or prerelease.

## Remote PWA preview

Every push to `main` or `nightly` deploys the Remote PWA to a Cloud Run
service. The GCP project, region, registry, service name and deploy identity
come from repository variables: `GCP_PROJECT_ID`, `GCP_REGION`,
`GAR_REPOSITORY`, `CLOUD_RUN_SERVICE`, `CLOUD_RUN_RUNTIME_SERVICE_ACCOUNT`,
`GCP_WORKLOAD_IDENTITY_PROVIDER` and `GCP_DEPLOY_SERVICE_ACCOUNT`. The one-time
GCP setup is `scripts/gcp/setup-remote-pwa-preview.sh`.

On pull requests, `Code Quality`'s `Remote PWA Build` job runs the deploy's
frontend-only install and build, so a change that breaks it fails `CI result`
before it reaches `main`. Keep its two steps the same as the deploy's.

The phone app's update server, Cloud Run service `pane-native-updates`, lives
in the same project and uses the same registry, deploy identity and runtime
service account. `native-updates.yml` names the service itself, and the
first deploy creates it.

## Secrets and variables

Names only; values live in the GitHub repository settings.

| Name | Used by | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | all | Provided by Actions |
| `NPM_TOKEN`, `PYPI_API_TOKEN` | `build.yml` | Fallback only. npm and PyPI publish through trusted publishing (repository `greenfield-inc/Pane`, workflow `build.yml`, PyPI environment `pypi`). Use a token only for manual recovery, never commit `.npmrc` or `.pypirc`, and revoke the token afterwards |
| `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_SPECIFIC_PASSWORD` | `build.yml` (and `APPLE_TEAM_ID` in `native-testflight.yml`) | macOS signing. It turns on only when all five are set and the `sign` input is not unchecked; otherwise builds are unsigned |
| `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` | `native-testflight.yml` (`ios-testflight` and `ios-app-store` environments: `main` only, and `parsakhaz` must approve each run) | App Store Connect team API key (Admin role; the `.p8` base64-encoded) for TestFlight uploads, sending builds to testers and submitting for App Review; `APPLE_TEAM_ID` above names the team. See [iOS releases](docs/NATIVE_MOBILE.md#ios-releases) |
| `HOMEBREW_TAP_TOKEN` | `build.yml` | Pushes the Homebrew cask. Needs contents write on `greenfield-inc/homebrew-tap`. See [Package-manager distribution](#package-manager-distribution) |
| `SITE_REPO_DISPATCH_TOKEN` | `build.yml`, `notify-website.yml` | Sends the `pane-release` event to the website repo |
| `TRAFFIC_TOKEN` | `traffic-snapshot.yml` | Reads repository traffic |
| `PANE_RELAY_ACME_EMAIL`, `PANE_RELAY_APNS_KEY_ID`, `PANE_RELAY_APNS_TEAM_ID`, `PANE_RELAY_ANDROID_CERT_SHA256` variables | `relay-deploy.yml` | Relay certificates, iOS alerts and app links; see [relay/deploy/RUNBOOK.md](relay/deploy/RUNBOOK.md) |
| `PANE_ANDROID_GOOGLE_SERVICES_JSON` | `native-android.yml`, `native-apk.yml` | Firebase Android app config, base64; see [native/README.md](native/README.md#firebase-config-google-servicesjson) |
| `PANE_ANDROID_KEYSTORE_BASE64`, `PANE_ANDROID_KEYSTORE_PASSWORD`, `PANE_ANDROID_KEY_ALIAS`, `PANE_ANDROID_KEY_PASSWORD` | `native-apk.yml` (`android-release` environment) | Release signing of the published APK. See [Android APK](#android-apk) |
| `GCP_*`, `CLOUD_RUN_*` variables | `deploy-remote-pwa-preview.yml`, `native-updates.yml` (all but `CLOUD_RUN_SERVICE`) | See [Remote PWA preview](#remote-pwa-preview) |

Local development needs no secrets and no `.env` file.

## Migrations

Pane's SQLite schema is `main/src/database/schema.sql`. Later changes are
inline migrations in `main/src/database/database.ts`. They run when the app
starts, on each user's machine, against `<PANE_DIR>/sessions.db`. There is no
server database.

- Never run a migration against your real `~/.pane/sessions.db`. It applies on
  the next restart of the installed app after the release ships.
- To prove a migration on real data, copy the database with SQLite's online
  backup. The database runs in WAL mode (`database.ts`), so a plain file copy
  can miss recent writes that are still in the `-wal` file. Then run
  `pnpm --filter main build` and a script that requires
  `main/dist/main/src/database/database.js` against the copy and calls
  `initialize()`. Put the before and after numbers in the PR.
- Vitest already points `PANE_DIR` at a temporary directory
  (`main/src/test/setup.ts`). Any ad-hoc script that imports the database
  service must set `PANE_DIR` itself.
