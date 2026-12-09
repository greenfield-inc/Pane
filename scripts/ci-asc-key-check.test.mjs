// node --test scripts/ci-asc-key-check.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { keyExposures } from './ci-asc-key-check.mjs';

const workflow = (jobs, top = '') => `name: x\non: push\n${top}jobs:\n${jobs}`;

test("every workflow in the repository keeps the App Store Connect key out of xcodebuild's environment and out of artifacts", () => {
  const dir = '.github/workflows';
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    assert.deepEqual(keyExposures(readFileSync(join(dir, file), 'utf8')), [], file);
  }
});

test('a step that runs xcodebuild with the key in its environment is caught', () => {
  const found = keyExposures(workflow(`  build:
    runs-on: macos-latest
    steps:
    - name: Archive
      env:
        ASC_KEY_P8: \${{ secrets.ASC_KEY_P8 }}
      run: |
        xcodebuild archive
`));
  assert.equal(found.length, 1);
  assert.match(found[0], /Job build, step "Archive": runs xcodebuild with ASC_KEY_P8/);
});

test('the key in the job or workflow environment counts for every step', () => {
  const step = `    steps:
    - name: Archive
      run: xcodebuild archive
`;
  assert.equal(keyExposures(workflow(`  build:
    env:
      ASC_KEY_P8: \${{ secrets.ASC_KEY_P8 }}
${step}`)).length, 1);
  assert.equal(keyExposures(workflow(`  build:\n${step}`, 'env:\n  ASC_KEY_P8: ${{ secrets.ASC_KEY_P8 }}\n')).length, 1);
});

test('a job that reads the key may not upload artifacts; other jobs may', () => {
  const upload = `    - name: Keep the log
      uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1
      with:
        path: log.txt
`;
  const found = keyExposures(workflow(`  build:
    steps:
    - name: Write the key
      env:
        ASC_KEY_P8: \${{ secrets.ASC_KEY_P8 }}
      run: printf '%s' "$ASC_KEY_P8" | base64 --decode > key.p8
${upload}  other:
    steps:
${upload}`));
  assert.deepEqual(found, ['Job build, step "Keep the log": uploads an artifact in a job that reads ASC_KEY_P8; artifacts are public and never masked.']);
});

test('a step that only writes the key file, and xcodebuild in a step without it, pass; comments are ignored', () => {
  assert.deepEqual(keyExposures(workflow(`  build:
    steps:
    # xcodebuild takes the key only as a file (ASC_KEY_P8 is decoded below).
    - name: Write the key
      env:
        ASC_KEY_P8: \${{ secrets.ASC_KEY_P8 }}
      run: printf '%s' "$ASC_KEY_P8" | base64 --decode > key.p8
    - name: Archive
      env:
        ASC_KEY_ID: \${{ secrets.ASC_KEY_ID }}
      run: xcodebuild archive -authenticationKeyPath key.p8
`)), []);
});
