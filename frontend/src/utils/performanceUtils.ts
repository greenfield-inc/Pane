const isDocumentVisible = () => {
  return document.visibilityState === 'visible';
};

/**
 * An interval that slows to `inactiveInterval` (default: 10 times
 * `activeInterval`) while the document is hidden. Returns its cleanup.
 */
export const createVisibilityAwareInterval = (
  callback: () => void,
  activeInterval: number,
  inactiveInterval?: number
): (() => void) => {
  let intervalId: NodeJS.Timeout | null = null;

  const updateInterval = () => {
    if (intervalId) {
      clearInterval(intervalId);
    }

    const interval = isDocumentVisible() ? activeInterval : (inactiveInterval || activeInterval * 10);
    intervalId = setInterval(callback, interval);
  };

  updateInterval();

  const handleVisibilityChange = () => updateInterval();
  document.addEventListener('visibilitychange', handleVisibilityChange);

  return () => {
    if (intervalId) {
      clearInterval(intervalId);
    }
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  };
};
