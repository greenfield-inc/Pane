import { realpathSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter } from 'path';

/**
 * GIT_CEILING_DIRECTORIES for tests: Git stops looking for a repository at the temporary folder.
 * Without it, a Git command in a fixture whose repository is gone or not made yet uses the
 * repository around the temporary folder. On Windows that folder is inside the home folder, which
 * some people keep in Git, and tests have left commits, branches and ignore lines there.
 * Both spellings, because the path Git compares can be the real one (macOS links /var, and Windows
 * can give a short name such as RUNNER~1).
 */
export function gitCeiling(temporaryFolder = tmpdir()): string {
  return [...new Set([temporaryFolder, realpathSync.native(temporaryFolder)])].join(delimiter);
}
