import type { TabMove } from '@shared/panelOrder';
import type { AgentState } from '@shared/types/agentStatus';
import type { ToolPanel } from '@shared/types/panels';
import { router } from 'expo-router';
import { Alert } from 'react-native';

import { useDaemon, useInvokeMutation } from '@/daemon';
import { useAffordances } from '@/features/hosts/hostSettings';
import { toastFailure, type MenuAction } from '@/ui';

import { closeOthersPrompt, tabActions } from './tabActions';

/** A tab menu's rows beside Close, and the line under its title when the computer can't do one of them. */
export interface TabMenu {
  actions: MenuAction[];
  message?: string;
}

/**
 * What a long press on one of a Pane's tabs offers beside Close: Rename, Move left, Move right and
 * Close other tabs, each where the computer's rules allow it (`tabActions`). `strip` is the tabs as
 * drawn, `chatId` a Session's agent chat, and `show` brings a tab forward.
 */
export function useTabMenu({ paneId, strip, chatId, agentStatus, show }: {
  paneId: string;
  strip: readonly ToolPanel[];
  chatId?: string;
  agentStatus: Readonly<Record<string, AgentState | undefined>>;
  show: (tab: ToolPanel) => void;
}): (tab: ToolPanel) => TabMenu {
  const { profile } = useDaemon();
  const affordances = useAffordances();
  // The computer's `panel:updated` events refresh the list too; this covers a host that sent none.
  const moveTab = useInvokeMutation<[TabMove]>('panels:move', { invalidates: ['panels:list'] });
  const deletePanel = useInvokeMutation<[string]>('panels:delete', { invalidates: ['panels:list', 'panels:getActive'] });

  return tab => {
    const offered = tabActions(strip, tab, { moves: affordances.data?.moveTabs === true, chatId });
    const move = (request: TabMove) => moveTab.mutate([request], { onError: error => toastFailure(`Couldn’t move “${tab.title}”`, error) });
    const closeOthers = async () => {
      // The tab that stays is the one left to look at.
      show(tab);
      const failed: unknown[] = [];
      for (const other of offered.others) {
        try {
          await deletePanel.mutateAsync([other.id]);
        } catch (error) {
          failed.push(error);
        }
      }
      if (failed.length > 0) toastFailure(failed.length === 1 ? 'Couldn’t close a tab' : `Couldn’t close ${failed.length} tabs`, failed[0]);
    };
    const askCloseOthers = () => {
      const prompt = closeOthersPrompt(tab.title, offered.others, agentStatus);
      Alert.alert(prompt.title, prompt.message, [
        { text: 'Cancel', style: 'cancel' },
        { text: prompt.confirm, style: 'destructive', onPress: () => void closeOthers() },
      ]);
    };
    return {
      message: offered.movesNeedUpdate ? `Update Pane on ${profile.label} to move tabs from your phone.` : undefined,
      actions: [
        ...(offered.rename ? [{
          label: 'Rename',
          icon: { ios: 'pencil', android: 'edit' } as const,
          onPress: () => router.push({ pathname: '/pane/[paneId]/rename-panel', params: { paneId, panelId: tab.id, title: tab.title } }),
        }] : []),
        ...(offered.move.left ? [{ label: 'Move left', icon: { ios: 'arrow.left', android: 'arrow_back' } as const, onPress: () => move(offered.move.left as TabMove) }] : []),
        ...(offered.move.right ? [{ label: 'Move right', icon: { ios: 'arrow.right', android: 'arrow_forward' } as const, onPress: () => move(offered.move.right as TabMove) }] : []),
        ...(offered.others.length > 0 ? [{ label: 'Close other tabs', icon: { ios: 'xmark.rectangle', android: 'tab_close' } as const, onPress: askCloseOthers }] : []),
      ],
    };
  };
}
