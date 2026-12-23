# Install Pane on an Android phone

The `Native Android APK` workflow (`.github/workflows/native-apk.yml`) builds a release APK for 64-bit Arm (`arm64-v8a`) phones. It runs only when started by hand.

**Published build.** After a maintainer runs the workflow with **publish** checked, download `https://github.com/greenfield-inc/Pane/releases/download/android-latest/pane-android.apk` on the phone, open it, and allow your browser to install apps when Android asks. It is signed with the same upload key as the APKs maintainers sideloaded, so it installs over them ([RUNBOOK](../RUNBOOK.md#android-apk)). Until the first publish that address answers 404.

**Test build.** Run the workflow with **publish** unchecked, on any branch (`gh workflow run native-apk.yml --ref <branch>`; a fork can run it too, once the workflow is on its default branch). Download the artifact and install it over USB, with USB debugging on:

```bash
gh run download <run-id> -n pane-android-apk
adb install -r app-release.apk
```

A test build is signed with the Expo template's debug key, which is public. Android refuses to update an app with one signed by another key, so moving between a test build and the published build means uninstalling first, then pairing again.

**Pair it.** On the computer, choose **Pair a device**. The app opens on the camera the first time; later, use **Settings › Add a machine**. Scan inside the app: the camera app opens it only for builds whose certificate the relay lists ([app links](../relay/deploy/RUNBOOK.md)).

Either build then takes [over-the-air updates](../native/README.md#over-the-air-updates) for its runtime version, so a test build from a branch stops running the branch's JavaScript once `main` publishes a newer update.
