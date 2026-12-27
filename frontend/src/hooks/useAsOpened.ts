import { useState } from 'react';

/**
 * What `current` was when this opened (the first value known, if there was none yet). The app can
 * change what is underneath New while you type, and that must not change what you asked for.
 * The second value takes the current one again.
 */
export function useAsOpened<Value>(current: Value | undefined): [Value | undefined, () => void] {
  const [opened, setOpened] = useState(current);
  if (opened === undefined && current !== undefined) setOpened(current);
  return [opened, () => setOpened(undefined)];
}
