// node --test scripts/ci-asc-key-check.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { keyExposures } from './ci-asc-key-check.mjs';

const workflow = (jobs, top = '') => `name: x\non: push\n${top}jobs:\n${jobs}`;
const KEY_ENV = 'ASC_KEY_P8: ${{ secrets.ASC_KEY_P8 }}';

test("every workflow in the repository keeps the App Store Connect key out of xcodebuild's environment and out of artifacts", () => {
  const dir = '.github/workflows';
  const files = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));
  assert.ok(files.length > 10, 'the workflows were found');
  for (const file of files) {
    assert.deepEqual(keyExposures(readFileSync(join(dir, file), 'utf8')), [], file);
  }
});

// The same job, with steps at four spaces (as native-testflight.yml writes
// them) and at six (as most other workflows here do).
for (const [indent, pad] of [['four', ''], ['six', '  ']]) {
  test(`steps indented at ${indent} spaces are read: xcodebuild with the key, and an upload in its job, are caught`, () => {
    const found = keyExposures(workflow(`  build:
    runs-on: macos-latest
    steps:
${pad}    - name: Archive
${pad}      env:
${pad}        ${KEY_ENV}
${pad}      run: |
${pad}        xcodebuild archive
${pad}    - uses: actions/upload-artifact@v4
${pad}      with:
${pad}        path: log.txt
`));
    assert.deepEqual(found, [
      'Job build, step "Archive": runs xcodebuild with ASC_KEY_P8 in its environment, so build phases can print the key into the log.',
      'Job build, step "actions/upload-artifact@v4": uploads an artifact in a job that reads ASC_KEY_P8; artifacts are public and never masked.',
    ]);
  });
}

test('the key in the job env or the workflow env counts for every step', () => {
  const steps = `    steps:
      - name: Archive
        run: xcodebuild archive
`;
  assert.deepEqual(keyExposures(workflow(`  build:
    env:
      ${KEY_ENV}
${steps}`)), ['Job build, step "Archive": runs xcodebuild with ASC_KEY_P8 in its environment, so build phases can print the key into the log.']);
  assert.deepEqual(keyExposures(workflow(`  build:\n${steps}`, `env:\n  ${KEY_ENV}\n`)), ['Job build, step "Archive": runs xcodebuild with ASC_KEY_P8 in its environment, so build phases can print the key into the log.']);
  // Under another variable name, the secret is still the key.
  assert.equal(keyExposures(workflow(`  build:
    env:
      P8: \${{ secrets.ASC_KEY_P8 }}
${steps}`)).length, 1);
});

test('a job that reads the key may not upload artifacts; other jobs may', () => {
  const upload = `      - name: Keep the log
        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1
        with:
          path: log.txt
`;
  const found = keyExposures(workflow(`  build:
    steps:
      - name: Write the key
        env:
          ${KEY_ENV}
        run: printf '%s' "$ASC_KEY_P8" | base64 --decode > key.p8
${upload}  other:
    steps:
${upload}`));
  assert.deepEqual(found, ['Job build, step "Keep the log": uploads an artifact in a job that reads ASC_KEY_P8; artifacts are public and never masked.']);
});

test('a step that writes an App Store Connect value into $GITHUB_ENV is caught', () => {
  const found = keyExposures(workflow(`  build:
    steps:
      - name: Pass the key on
        env:
          ${KEY_ENV}
        run: echo "ASC_KEY_P8=$ASC_KEY_P8" >> "$GITHUB_ENV"
      - name: Pass the key file on
        run: |
          echo "ASC_KEY_PATH=$RUNNER_TEMP/asc/AuthKey_x.p8" >> "$GITHUB_ENV"
      - name: Something else
        run: echo "NODE_ENV=production" >> "$GITHUB_ENV"
`));
  assert.deepEqual(found, [
    'Job build, step "Pass the key on": writes an App Store Connect value into $GITHUB_ENV, which hands it to every later step, xcodebuild included.',
    'Job build, step "Pass the key file on": writes an App Store Connect value into $GITHUB_ENV, which hands it to every later step, xcodebuild included.',
  ]);
});

test("a job that parses to no steps fails the check, so a layout it can't read never passes; a reusable-workflow job is fine", () => {
  assert.deepEqual(keyExposures(workflow(`  build:
    runs-on: ubuntu-latest
    steps: []
  odd:
    runs-on: ubuntu-latest
  call:
    uses: ./.github/workflows/other.yml
`)), [
    "Job build: parses to no steps, so this check can't tell whether it keeps ASC_KEY_P8 safe.",
    "Job odd: parses to no steps, so this check can't tell whether it keeps ASC_KEY_P8 safe.",
  ]);
});

test('a step that only writes the key file, and xcodebuild in a step without it, pass; comments are ignored', () => {
  assert.deepEqual(keyExposures(workflow(`  build:
    steps:
    # xcodebuild takes the key only as a file (ASC_KEY_P8 is decoded below).
    - name: Write the key
      env:
        ${KEY_ENV}
      run: |
        # xcodebuild reads this file; the variable stays in this step.
        printf '%s' "$ASC_KEY_P8" | base64 --decode > key.p8
    - name: Archive
      env:
        ASC_KEY_ID: \${{ secrets.ASC_KEY_ID }}
      run: xcodebuild archive -authenticationKeyPath key.p8
`)), []);
});
