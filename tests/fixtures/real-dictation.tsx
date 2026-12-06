import { ListeningBar, useControllerDictation } from '../../frontend/src/controller/ControllerDictation';

/**
 * The desktop's own dictation layer, for a test page that wants a mic to record for real.
 * It lives in a file of its own: a component declared in a test page's entry file makes Vite's
 * React plugin import that file again by its normalized address, which on Linux differs from the
 * address the page was loaded by ("/@fs//home/…"), so the whole page would mount twice.
 */
export function RealDictation() {
  return <ListeningBar dictation={useControllerDictation()} />;
}
