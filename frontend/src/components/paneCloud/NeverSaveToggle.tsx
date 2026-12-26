import { useState } from 'react';
import { Cloud } from 'lucide-react';
import { askingFirst, changeCloud, offerToDelete, stoppedBy, usePaneCloudStore } from '../../stores/paneCloudStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { Toggle } from '../ui/Toggle';

/** Project settings: "Never save to Pane Cloud". It takes effect at once, without the dialog's Save. */
export function NeverSaveToggle({ projectId }: { projectId: number }) {
  const cloud = usePaneCloudStore(state => state.cloud);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!cloud?.on) return null;

  const change = async (never: boolean) => {
    setBusy(true);
    setError(null);
    const before = useOrchestrationSessionStore.getState().sessions;
    let stopped: string[] = [];
    try {
      await askingFirst(async confirmed => { stopped = await changeCloud({ kind: 'project', projectId, never }, confirmed); }, { is: 'project' });
      await usePaneCloudStore.getState().load();
      offerToDelete(stoppedBy(before.filter(session => stopped.includes(session.id)).map(session => ({ session })), null));
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'The project was not changed.'));
    }
    setBusy(false);
  };

  return (
    <div className="flex items-center gap-3">
      <Cloud className="h-5 w-5 flex-shrink-0 text-interactive" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-text-primary">Never save to Pane Cloud</div>
        <div className="mt-0.5 text-xs text-text-secondary">For work that must stay on your computers. A Session with a Pane in this project isn’t saved, whatever its group says. Takes effect at once, on this computer.</div>
        {error && <p role="alert" className="mt-1 text-xs text-status-error">{error}</p>}
      </div>
      <Toggle checked={cloud.neverProjects.includes(projectId)} disabled={busy} aria-label="Never save to Pane Cloud" size="sm" onChange={next => void change(next)} />
    </div>
  );
}
