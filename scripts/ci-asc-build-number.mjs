#!/usr/bin/env node
// Prints the build number for the next TestFlight upload of the iOS app: one
// past the highest build App Store Connect has for the app, and never below
// one past ios.buildNumber in native/app.json. Asking App Store Connect keeps
// a build uploaded by hand from Xcode in the count, so the workflow and
// manual uploads can't collide (.github/workflows/native-testflight.yml).
//
//   ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8=<base64 .p8> \
//     node scripts/ci-asc-build-number.mjs <bundle-id> <app.json build number>
//
// ASC_KEY_PATH=AuthKey.p8 may stand in for ASC_KEY_P8. The workflow passes the
// key in the environment, so no key file is on disk while the steps after
// this one (expo prebuild, pod install) run.
//
// The key needs read access to the app's builds; any App Store Connect role
// has it. The script prints the number and nothing else on stdout.
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const API = 'https://api.appstoreconnect.apple.com/v1';

/** One past the highest whole-number build, and at least one past `floor`. */
export function nextBuildNumber(versions, floor) {
  const base = Number.parseInt(floor ?? '', 10);
  if (!Number.isSafeInteger(base)) {
    throw new Error(`native/app.json has no whole-number expo.ios.buildNumber (got ${JSON.stringify(floor)}). Set ios.buildNumber to the last build uploaded, such as "22", and run again.`);
  }
  const uploaded = versions.filter((version) => /^\d+$/.test(version)).map(Number);
  return Math.max(base, ...uploaded) + 1;
}

/** A short-lived ES256 token for the App Store Connect API. */
export function appStoreConnectToken({ keyId, issuerId, privateKeyPem, now = Math.floor(Date.now() / 1000) }) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${part({ iss: issuerId, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key: createPrivateKey(privateKeyPem), dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${signature.toString('base64url')}`;
}

async function get(path, token) {
  const response = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) {
    // One line: a workflow annotation shows only the first, and a later line
    // of Apple's body must not read as a workflow command.
    const body = (await response.text()).replace(/\s+/g, ' ').slice(0, 500);
    throw new Error(`App Store Connect answered ${response.status} for ${path.split('?')[0]}: ${body}. Check that ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 in the ios-testflight environment belong to one active key of the team that owns the app.`);
  }
  return response.json();
}

async function main() {
  const [bundleId, floor] = process.argv.slice(2);
  const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuerId, ASC_KEY_P8: keyBase64, ASC_KEY_PATH: keyPath } = process.env;
  if (!bundleId || !keyId || !issuerId || !(keyBase64 || keyPath)) {
    throw new Error('Usage: ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8=<base64 .p8> (or ASC_KEY_PATH=<.p8 file>) node scripts/ci-asc-build-number.mjs <bundle-id> <app.json build number>');
  }
  const privateKeyPem = keyBase64 ? Buffer.from(keyBase64, 'base64').toString('utf8') : readFileSync(keyPath, 'utf8');
  const token = appStoreConnectToken({ keyId, issuerId, privateKeyPem });
  const apps = await get(`/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId&limit=1`, token);
  const appId = apps.data?.[0]?.id;
  if (!appId) throw new Error(`App Store Connect has no app with the bundle ID ${bundleId} that this key can see. Create the app record, or use a key of the team that owns it.`);
  // Builds of every version, newest uploads first, including ones still processing.
  const builds = await get(`/builds?filter[app]=${appId}&sort=-uploadedDate&fields[builds]=version&limit=200`, token);
  const versions = (builds.data ?? []).map((build) => build.attributes?.version ?? '');
  const next = nextBuildNumber(versions, floor);
  console.error(`App Store Connect app ${appId} lists ${versions.length} builds; app.json says ${floor}. Next build: ${next}.`);
  console.log(String(next));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
