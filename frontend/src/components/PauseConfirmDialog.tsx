import { Pause } from 'lucide-react';
import { runPauseAction, usePauseConfirmStore } from '../utils/pause';
import { ConfirmDialog } from './ConfirmDialog';

/** Asks before a pause that takes back questions waiting in Approvals. */
export function PauseConfirmDialog() {
  const request = usePauseConfirmStore(state => state.request);
  if (!request) return null;
  const { command } = request.target;
  return (
    <ConfirmDialog
      isOpen
      onClose={() => usePauseConfirmStore.setState({ request: null })}
      onConfirm={() => void runPauseAction(request.target, true, true)}
      title={command ? 'Stop this command?' : `Pause this ${request.noun}?`}
      message={command
        ? `${request.questions === 1 ? '1 question' : `${request.questions} questions`} waiting in Approvals will be withdrawn, because the command that asked stops.`
        : request.questions === 1
          ? '1 question waiting in Approvals will be withdrawn, because the agent that asked it stops. It can ask again after you resume.'
          : `${request.questions} questions waiting in Approvals will be withdrawn, because the agents that asked them stop. They can ask again after you resume.`}
      confirmText={command ? 'Stop' : 'Pause'}
      variant="warning"
      icon={<Pause className="h-6 w-6 flex-shrink-0 text-status-warning" />}
    />
  );
}
