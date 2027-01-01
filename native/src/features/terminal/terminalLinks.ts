import { isHostLocalUrl } from '@shared/utils/browserUrl';

/** The desktop terminal's rule for where a link ends (xterm's web links), and files. */
const LINKS = /(?:https?|file):\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/giu;

/** The page on the computer (localhost, a file) whose address `text` shows at `at`. */
export function hostLinkAt(text: string, at: number): string | null {
  for (const { 0: url, index } of text.matchAll(LINKS)) {
    if (at >= index && at < index + url.length) return isHostLocalUrl(url) ? url : null;
  }
  return null;
}
