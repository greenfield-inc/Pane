import { useCallback, useEffect, useState } from 'react';
import { isConfiguredAgent } from '../../../shared/agents';
import { plainProfileRef } from '../../../shared/agentProfiles';
import type { OrchestrationSessionProfileSwitchRequest, OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { ProfileAvatar } from '../components/profiles/ProfileAvatar';
import { ProfileSwitchConfirm } from '../components/SessionProfileMenu';
import { UndoToast } from '../components/ui/UndoToast';
import { isProfilesEnabled, useConfigStore } from '../stores/configStore';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import type { SessionProfileHost } from '../utils/sessionProfileHost';
import { profileReloadRequest, profileSwitchText, type ProfileSwitchChoice } from '../utils/sessionProfileSwitch';

interface SwitchToast {
  key: number;
  host: SessionProfileHost;
  sessionId: string;
  message: string;
  avatar: { ref?: string; agent: string };
  undo?: OrchestrationSessionProfileSwitchRequest;
}

/**
 * Switch and Reload profile from a Session's menu (T-63), for every sidebar that shows the items: at
 * once with Undo, unless the conversation can't go on, which asks first. The host given with a choice
 * runs it and its Undo, wherever the window or menu goes meanwhile. `onError`
 * shows why one failed (null clears it). Render `elements` (the confirmation and the toast) once.
 */
export function useSessionProfileChange(onError: (message: string | null) => void) {
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  const [confirmSwitch, setConfirmSwitch] = useState<{ host: SessionProfileHost; session: OrchestrationSessionSummary; choice: ProfileSwitchChoice } | null>(null);
  const [switchToast, setSwitchToast] = useState<SwitchToast | null>(null);
  // Profiles turned off (here or in another window): a waiting confirmation or Undo goes with it (review F-10).
  useEffect(() => {
    if (profiles) return;
    setConfirmSwitch(null);
    setSwitchToast(null);
  }, [profiles]);

  const runSwitch = useCallback(async (host: SessionProfileHost, session: OrchestrationSessionSummary, choice: ProfileSwitchChoice, undoable: boolean) => {
    // Already running it: nothing to switch.
    if (choice.effect === 'current') return;
    onError(null);
    try {
      // The host switches only if the Session and the switch's effect are still what the person saw (review F-1).
      const result = await host.switchProfile(session.id, {
        ref: choice.ref, agent: isConfiguredAgent(choice.agent) ? choice.agent : undefined,
        expect: { agent: session.agent, ref: session.agentProfile?.ref, effect: choice.effect },
      });
      if (!undoable || result.effect !== 'kept') { setSwitchToast(null); return; }
      const undoRef = result.previous.ref ?? plainProfileRef(result.previous.agent);
      setSwitchToast({
        key: Date.now(), host, sessionId: session.id, message: profileSwitchText(session, choice).done,
        avatar: { ref: choice.avatarRef, agent: choice.agent },
        // Back to the agent the host ran before, so a profile variant it can't tell on its own comes back too (review F-9).
        undo: undoRef ? { ref: undoRef, agent: result.previous.agent, expect: { agent: result.session.agent, ref: result.session.agentProfile?.ref, effect: 'kept' } } : undefined,
      });
    } catch (cause) {
      onError(`${session.name} did not switch to ${choice.label}. ${ipcErrorMessage(cause, 'The host did not answer.')}`);
    }
  }, [onError]);

  const requestSwitch = useCallback((host: SessionProfileHost, session: OrchestrationSessionSummary, choice: ProfileSwitchChoice) => {
    if (choice.effect === 'new-conversation') setConfirmSwitch({ host, session, choice });
    else void runSwitch(host, session, choice, true);
  }, [runSwitch]);

  const undoSwitch = async () => {
    const toast = switchToast;
    setSwitchToast(null);
    if (!toast?.undo) return;
    onError(null);
    try { await toast.host.switchProfile(toast.sessionId, toast.undo); }
    catch (cause) { onError(`The switch was not undone. ${ipcErrorMessage(cause, 'The host did not answer.')}`); }
  };

  const reloadProfile = useCallback((host: SessionProfileHost, session: OrchestrationSessionSummary) => {
    onError(null);
    host.reloadProfile(session.id, profileReloadRequest(session)).catch((cause: unknown) => {
      onError(`${session.name}'s profile was not reloaded. ${ipcErrorMessage(cause, 'The host did not answer.')}`);
    });
  }, [onError]);

  const elements = profiles && (<>
    <ProfileSwitchConfirm
      pending={confirmSwitch}
      onCancel={() => setConfirmSwitch(null)}
      onConfirm={() => { const pending = confirmSwitch; setConfirmSwitch(null); if (pending) void runSwitch(pending.host, pending.session, pending.choice, false); }}
    />
    {switchToast && (
      <UndoToast
        key={switchToast.key}
        lead={<ProfileAvatar profileRef={switchToast.avatar.ref} agent={switchToast.avatar.agent} size={16} />}
        message={switchToast.message}
        onUndo={() => void undoSwitch()}
        onDismiss={() => setSwitchToast(null)}
      />
    )}
  </>);

  return { requestSwitch, reloadProfile, elements };
}
