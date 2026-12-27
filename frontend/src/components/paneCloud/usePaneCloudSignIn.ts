import { useEffect, useState } from 'react';
import { cloudAnswer, usePaneCloudStore } from '../../stores/paneCloudStore';
import { useConfigStore } from '../../stores/configStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';

/** Signing this computer in to Pane Cloud, from Settings › Privacy or a group's page. `save` keeps a changed address; false when it could not. */
export function usePaneCloudSignIn(save: (address: string) => Promise<boolean>) {
  const signIn = usePaneCloudStore(state => state.cloud?.signIn);
  const saved = useConfigStore(state => state.config?.paneCloudService ?? '');
  const [address, setAddress] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setAddress(saved), [saved]);
  // Who is signed in may have changed at the service.
  useEffect(() => { void usePaneCloudStore.getState().load(true); }, []);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try { await action(); } catch (cause) { setError(ipcErrorMessage(cause, 'Pane did not say why.')); }
  };
  const saveAddress = async () => address.trim() === saved || save(address.trim());
  return {
    address, setAddress, saveAddress,
    start: () => run(async () => { if (await saveAddress()) await cloudAnswer(window.electronAPI?.paneCloud?.signIn()); }),
    /** Signs out, or gives up a sign-in that is waiting. */
    stop: () => run(async () => { await cloudAnswer(window.electronAPI?.paneCloud?.signOut()); }),
    waiting: Boolean(signIn && !('error' in signIn)),
    checking: Boolean(signIn && 'checking' in signIn),
    code: signIn && 'code' in signIn ? signIn : undefined,
    problem: error ?? (signIn && 'error' in signIn ? signIn.error : null),
  };
}
