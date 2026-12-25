import { useQueryClient } from '@tanstack/react-query';
import { createContext, use, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState, StyleSheet, View } from 'react-native';

import type { NotifySharedState } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { useNotifyCommand } from '@/features/notify/hooks';
import { ToastCard } from '@/ui';

import { archivedLine, createArchiveHold, withoutHeld, type HeldArchive } from './archiveHold';
import { closeCommand, closeOnLeftMachine } from './closeOnLeftMachine';

type ArchiveHold = ReturnType<typeof useHeldArchives>;
const ArchiveHoldContext = createContext<ArchiveHold | null>(null);

/**
 * Holds Home's swiped archives for the host's whole signed-in frame, so Home moving between the
 * phone layout and the docked column (a fold) keeps Undo. Render it inside `DaemonProvider`.
 */
export function ArchiveHoldProvider({ children }: { children: ReactNode }) {
  return <ArchiveHoldContext value={useHeldArchives()}>{children}</ArchiveHoldContext>;
}

/**
 * Swipe-to-archive on this machine's approvals: each close is held for Undo, then sent the way the
 * card's Close sends it with no reason. What is held goes out at once when the app leaves the
 * foreground or the machine's frame closes (`closeOnLeftMachine`), so an archive is never lost.
 */
export function useArchiveHold(): ArchiveHold {
  const hold = use(ArchiveHoldContext);
  if (!hold) throw new Error('useArchiveHold needs an ArchiveHoldProvider above it.');
  return hold;
}

function useHeldArchives() {
  const command = useNotifyCommand();
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  const machine = useRef(profile);
  useEffect(() => { machine.current = profile; });
  const [hold] = useState(() => createArchiveHold((id, reason) => command.mutateAsync([closeCommand({ id, reason })])));
  const state = useSyncExternalStore(hold.subscribe, hold.snapshot);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') hold.flush();
    });
    return () => {
      subscription.remove();
      hold.flush(entry => closeOnLeftMachine(queryClient, machine.current, entry));
    };
  }, [hold, queryClient]);
  return {
    ...state,
    archive: hold.archive,
    undo: hold.undo,
    dismiss: hold.dismiss,
    subscribe: hold.subscribe,
    snapshot: hold.snapshot,
  };
}

/** This machine's Approvals snapshot without what is held for Undo, for a Session's counts and lists. */
export function useUnheldNotify(state: NotifySharedState | undefined): NotifySharedState | undefined {
  const { hidden } = useArchiveHold();
  const { profile } = useDaemon();
  return withoutHeld(state, hidden, profile.id);
}

/**
 * "Archived <title> · Undo", floating `bottom` points above the screen's foot while a close is
 * held. It is the app's toast, kept up for as long as the hold lasts.
 */
export function ArchiveUndoBar({ held: all, onUndo, bottom }: { held: readonly HeldArchive[]; onUndo: () => void; bottom: number }) {
  // One dismissed from its own screen has the app's toast for its Undo.
  const held = all.filter(entry => !entry.toast);
  if (held.length === 0) return null;
  return (
    <View style={[styles.bar, { bottom }]}>
      <ToastCard testID="approvals-archive-toast" message={archivedLine(held)} action={{ label: 'Undo', onPress: onUndo }} actionTestID="approvals-archive-undo" actionLabel="Undo archive" />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: 16, right: 16 },
});
