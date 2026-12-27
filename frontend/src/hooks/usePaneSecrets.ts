import { useCallback, useEffect, useState } from 'react';
import type { PaneSecretsOverview } from '../../../shared/types/paneSecrets';

export type Outcome<T> = { ok: true; data: T | undefined } | { ok: false };
export type RunSecretChange = <T>(change: () => Promise<{ success: boolean; data?: T; error?: string }>, failure: string) => Promise<Outcome<T>>;

/** This computer's Pane secrets, never their values, and a way to change them that shows main's error and reloads the list. */
export function usePaneSecrets() {
  const [overview, setOverview] = useState<PaneSecretsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    const response = await window.electronAPI.paneSecrets.list().catch((err: Error) => ({ success: false as const, error: err.message, data: undefined }));
    if (response.success && response.data) {
      setOverview(response.data);
    } else {
      setError(response.error || 'Pane could not list your secrets.');
    }
  }, []);
  useEffect(() => {
    void refresh();
    return window.electronAPI.paneSecrets.onChanged(() => void refresh());
  }, [refresh]);

  const run: RunSecretChange = async (change, failure) => {
    setError(null);
    const response = await change().catch((err: Error) => ({ success: false, error: err.message, data: undefined }));
    if (!response.success) setError(response.error || failure);
    await refresh();
    return response.success ? { ok: true, data: response.data } : { ok: false };
  };
  return { overview, error, run };
}
