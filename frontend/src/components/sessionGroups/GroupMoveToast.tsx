import { useCallback } from 'react';
import { SquareDashed } from 'lucide-react';
import { useGroupMoveStore } from '../../stores/groupMoveStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { UndoToast } from '../ui/UndoToast';
import { GroupIcon } from './GroupIcon';

/** "Moved Loyalty points to Storefront · Undo", after a drop on a tile or Move to group. */
export function GroupMoveToast() {
  const move = useGroupMoveStore(state => state.move);
  const hostRevision = useOrchestrationSessionStore(state => state.hostRevision);
  const dismiss = useCallback(() => useGroupMoveStore.setState({ move: null }), []);
  // The window shows another computer's Sessions by now.
  if (!move || (move.hostRevision !== null && move.hostRevision !== hostRevision)) return null;
  return (
    <UndoToast
      key={move.key}
      message={move.message}
      lead={move.group ? <GroupIcon group={move.group} size={16} /> : <SquareDashed className="h-4 w-4 text-text-secondary" aria-hidden="true" />}
      onDismiss={dismiss}
      onUndo={() => void move.undo()}
    />
  );
}
