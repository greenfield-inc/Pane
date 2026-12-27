import { useConfigStore } from '../stores/configStore';
import { reportActionFailure } from '../stores/errorStore';

/**
 * Says that the settings file can't be read, where it is and why, until it can. It stays up over Settings,
 * whose changes it is about. The settings are always this computer's, also while another one is open here.
 */
export function SettingsFileBanner() {
  const problem = useConfigStore(state => state.config?.settingsFileProblem);
  if (!problem) return null;

  return (
    <div role="alert" className="flex shrink-0 items-center gap-3 border-b border-border-primary bg-surface-secondary px-4 py-1.5 text-xs text-text-secondary">
      <p className="min-w-0 flex-1">
        <span className="text-text-primary">
          {problem.neverRead
            ? "Pane can't read its settings file on this computer, so it is using default settings."
            : "Pane can't read its settings file on this computer."}
        </span>{' '}
        Pane loads it once it is fixed. What you change until then is lost if you quit first.
        <span className="mt-0.5 block select-text break-words"><code>{problem.path}</code>: {problem.reason}</span>
      </p>
      <button
        type="button"
        onClick={() => void reportActionFailure('Could not show the settings file', window.electronAPI.invoke('app:showItemInFolder', problem.path))}
        className="flex shrink-0 items-center rounded-md px-2 py-1 font-medium text-interactive hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
      >
        Show file
      </button>
    </div>
  );
}
