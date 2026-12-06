// node --test scripts/ci-asc-build-number.test.mjs
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';

import { appStoreConnectToken, nextBuildNumber } from './ci-asc-build-number.mjs';

test('the next build number is one past the highest uploaded build', () => {
  assert.equal(nextBuildNumber(['21', '23', '22'], '22'), 24);
});

test('the app.json build number is the floor when App Store Connect has none higher', () => {
  assert.equal(nextBuildNumber([], '22'), 23);
  assert.equal(nextBuildNumber(['5'], '22'), 23);
});

test('builds are compared as numbers, not strings', () => {
  assert.equal(nextBuildNumber(['9', '100', '23'], '1'), 101);
});

test('a build number that is not a whole number is ignored', () => {
  assert.equal(nextBuildNumber(['1.2.3', 'abc', '30'], '22'), 31);
});

test('a missing floor fails with the next step', () => {
  assert.throws(() => nextBuildNumber(['30'], undefined), /ios\.buildNumber/);
});

test('the token is an ES256 JWT for App Store Connect that the key verifies', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const token = appStoreConnectToken({ keyId: 'KEY123', issuerId: 'issuer-uuid', privateKeyPem: pem, now: 1_000_000 });
  const [header, payload, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { alg: 'ES256', kid: 'KEY123', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url').toString()), {
    iss: 'issuer-uuid', iat: 1_000_000, exp: 1_000_000 + 600, aud: 'appstoreconnect-v1',
  });
  const ok = verify('sha256', Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
  assert.equal(ok, true);
});
