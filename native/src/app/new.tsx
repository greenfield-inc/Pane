import { useIsMutating } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router, Stack, useLocalSearchParams, useNavigation } from 'expo-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CREATE_ON_MACHINE } from '@/daemon/machines';
import { useDuo } from '@/features/duo/duoStore';
import { FocusScope } from '@/features/controller/FocusScope';
import { useConnectionPresence } from '@/features/hosts/useConnectionPresence';
import { KeepsSidebar, useSidebarInset } from '@/features/layout/BesideColumn';
import { useMachinePrefs, type NewKind } from '@/features/machines/machinePrefs';
import { MachineMark } from '@/features/machines/MachineMark';
import { useMachines } from '@/features/machines/useMachines';
import { newId } from '@/features/newSession/attempt';
import { creatable, machineBlocked, machineDetail, reachable, startMachine } from '@/features/newSession/newMachine';
import { newPaneDraft, NewPane } from '@/features/newSession/NewPane';
import { BarButton, useTextSizeKey } from '@/features/newSession/NewParts';
import { newBack, openedDraft, useNewDrafts, type NewPage } from '@/features/newSession/newDrafts';
import { NewSession } from '@/features/newSession/NewSession';
import { PickerSheet } from '@/features/newSession/PickerSheet';
import { Notice } from '@/features/panes/PaneKit';
import { RowTouch } from '@/features/panes/RowTouch';
import { useSessions } from '@/features/sessions/hooks';
import { useTheme } from '@/theme';
import { BottomGap, failureHaptic, toastFailure, KeyboardAvoider, pageStyle, Segments } from '@/ui';
import { SHEET_MAX_WIDTH } from '@/ui/Sheet';
import { showToast } from '@/ui/toast';

type NewParams = {
  kind?: NewKind;
  /** A repository's own +, on the machine the phone is on. */
  projectId?: string;
  /** The machine a link names. */
  host?: string;
  /** The Session New was opened from, on the machine the phone is on. */
  sessionId?: string;
  /** The Session Group New was opened from, on the machine the phone is on. */
  groupId?: string;
};

/**
 * New, full screen: a Session or a Pane, on any machine this phone can create on. It mirrors the
 * desktop's New Session page (CreateNewPage.tsx), whose rules it shares (shared/newSession). What is
 * written for a Session is kept outside the screen until it is sent (useNewDrafts), so closing New,
 * opening a Session on another machine or a create that fails never loses it. Create goes straight to
 * the picked machine; then the phone switches there and opens what it made.
 */
function NewScreen({ newKey, page, setPage, dictating, setDictating, finishing, onFinished, onClose }: {
  newKey: string; page: NewPage; setPage: (page: NewPage) => void; dictating: boolean; setDictating: (dictating: boolean) => void;
  /** Close was asked for while a dictation ran: New waits for its words. */
  finishing: boolean; onFinished: (message: boolean) => void; onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const sidebar = useSidebarInset();
  const params = useLocalSearchParams<NewParams>();
  const machines = useMachines();
  const { lastNew, newKind, setLastNew, setNewKind } = useMachinePrefs();
  const here = params.projectId !== undefined || params.sessionId !== undefined || params.groupId !== undefined;
  const { session, mayLeave, setMachineKey, setShownKey, entered, left } = useNewDrafts();
  const [pickedKey, setPickedKey] = useState(() => startMachine(machines, { named: params.host, draft: openedDraft(useNewDrafts.getState()).machineKey, last: lastNew, here }));
  const pickMachine = (key: string) => {
    setPickedKey(key);
    setMachineKey(key);
  };
  const usable = creatable(machines);
  const machine = usable.find(candidate => candidate.key === pickedKey) ?? usable.find(candidate => candidate.current) ?? usable[0];
  // What a link or button opened New on, until the person switches; their own switch is remembered, as on the desktop.
  const [openedOn, setOpenedOn] = useState(params.kind);
  // On the Duo on its side New is the sidebar's New Session, Claude's new chat: no picker of Session or Pane.
  // The unfolded Duo on its side opens New as a new chat, Claude-style, unless it was opened for a Pane.
  const duo = useDuo(state => state.active) && params.kind !== 'pane';
  const kind = duo ? 'session' : openedOn ?? newKind;
  const [pickingMachine, setPickingMachine] = useState(false);
  const [pane, setPane] = useState(newPaneDraft);
  const [repositories, setRepositories] = useState<Readonly<Record<string, number>>>(() => {
    const current = machines.find(candidate => candidate.current);
    return params.projectId && current ? { [current.key]: Number(params.projectId) } : {};
  });
  const openedFrom = useSessions().data?.sessions.find(candidate => candidate.id === params.sessionId);
  // While a create is in flight the screen stays (no Close, no swipe back), so its answer still opens what it made.
  // Once only the wait for a Pane to show is left it can close: a message then says how that ended.
  const creating = useIsMutating({ mutationKey: CREATE_ON_MACHINE }) > 0;
  const held = creating && !mayLeave;

  const open = (target: { paneId: string } | { sessionId: string }, leave: boolean) => {
    if (!machine) return;
    const go = leave ? router.replace : router.push;
    // `/open` switches to another machine first, then opens it there.
    if (!machine.current) go({ pathname: '/open', params: { host: machine.key, ...target } });
    else if ('paneId' in target) go({ pathname: '/pane/[paneId]', params: { paneId: target.paneId } });
    else go({ pathname: '/session/[sessionId]', params: { sessionId: target.sessionId } });
  };
  // A notification or a link can take the person elsewhere while a create runs: its answer then leaves that screen alone.
  const navigation = useNavigation();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    entered(newKey);
    return () => {
      mounted.current = false;
      left(newKey);
    };
  }, [entered, left, newKey]);
  const shownKey = machine?.key;
  useEffect(() => {
    if (shownKey) setShownKey(shownKey);
  }, [setShownKey, shownKey]);
  const inFront = () => mounted.current && navigation.isFocused();
  const created = (target: { paneId: string } | { sessionId: string }) => {
    if (!machine) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setLastNew(machine.key);
    setNewKind(kind);
    if (inFront()) open(target, true);
    else showToast({ message: `The ${kind === 'session' ? 'Session' : 'Pane'} was created on ${machine.name}.` });
  };
  const failed = (message: string) => {
    if (inFront()) failureHaptic();
    else toastFailure(message);
  };
  const switchKind = (next: NewKind) => {
    setOpenedOn(undefined);
    setNewKind(next);
  };
  const started = session.text.trim().length > 0 || session.images.length > 0 || session.files.length > 0;
  const textSize = useTextSizeKey();
  const { notice, retry } = useConnectionPresence();
  const shared = machine?.profile ? {
    machine: { ...machine, profile: machine.profile }, onPickMachine: () => setPickingMachine(true),
    block: machineBlocked(machine, { notice, others: !creating && !dictating && usable.some(other => other.key !== machine.key && reachable(other)) }), onRetry: retry,
  } : null;

  return (
    // The frame around every screen (WideFrame) keeps clear of the window's sides; on the folded iPhone Duo it
    // doesn't, and New stops at the status column itself, so Options and Save stay clear of it.
    <KeepsSidebar>
    <KeyboardAvoider testID="new-sheet" style={[styles.fill, pageStyle(theme.colors), { paddingTop: insets.top }, sidebar]}>
      {/* A swipe back closes New: not while it creates or a dictation runs, nor from a page of options, which Back leaves first. */}
      <Stack.Screen options={{ gestureEnabled: newBack(page, held, dictating) === 'close' }} />
      {page === 'main' ? (
        <View key={textSize} style={styles.bar}>
          {duo ? <View style={styles.fill} /> : (
            <>
              <BarButton testID="new-cancel" label="Close" ios="xmark" android="close" disabled={held} onPress={onClose} />
              <View style={styles.fill}>
                <Segments<NewKind> testIDPrefix="new-kind" selected={kind} onSelect={creating || dictating ? undefined : switchKind} items={[{ id: 'session', title: 'Session' }, { id: 'pane', title: 'Pane' }]} />
              </View>
            </>
          )}
          <BarButton testID="new-options" label={kind === 'session' ? 'Session options' : 'Pane options'} ios="slider.horizontal.3" android="tune" disabled={creating || dictating || !shared} onPress={() => setPage('options')} />
        </View>
      ) : null}
      {!shared ? <View style={[styles.fill, styles.none]}><Notice testID="new-no-machine" message="This phone can only watch your computers, so it can’t create anything on them." /></View> : kind === 'session' ? (
        <NewSession {...shared} groupId={params.groupId} duo={duo} newKey={newKey} busy={creating} dictating={dictating} onDictating={setDictating} finishing={finishing} onFinished={onFinished} page={page} setPage={setPage}
          onCreated={sessionId => created({ sessionId })} onFailed={failed}
          // With something written, New stays under a Session on this machine, so going back finds it; from another machine, the next New has it.
          onOpenRecent={sessionId => open({ sessionId }, !started)} />
      ) : (
        <NewPane {...shared} draft={pane} setDraft={setPane} shown={repositories} setShown={setRepositories} busy={creating} onFailed={failed} options={page !== 'main'} onCloseOptions={() => setPage('main')}
          session={openedFrom && shared.machine.current ? { id: openedFrom.id, name: openedFrom.name } : undefined}
          onCreated={paneId => created({ paneId })} />
      )}
      <PickerSheet testID="new-machine-sheet" title="Run on" visible={pickingMachine} onClose={() => setPickingMachine(false)} selected={machine?.key} onPick={pickMachine}
        options={machines.filter(candidate => candidate.profile).map(candidate => ({
          key: candidate.key, title: candidate.name, detail: machineDetail(candidate, lastNew), disabled: candidate.readOnly || !reachable(candidate),
          leading: <View style={styles.mark}><MachineMark os={candidate.os} slot={candidate.slot} state={candidate.state} /></View>,
        }))} />
      <BottomGap />
    </KeyboardAvoider>
    </KeepsSidebar>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  bar: { width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 52, paddingHorizontal: 8 },
  none: { padding: 16 },
  mark: { width: 28, alignItems: 'center' },
});

/** A controller stays inside New while it is open; B and Android's Back go back a page, then close it, and wait for a create. */
export default function NewRoute() {
  const [page, setPage] = useState<NewPage>('main');
  const mayLeave = useNewDrafts(state => state.mayLeave);
  const held = useIsMutating({ mutationKey: CREATE_ON_MACHINE }) > 0 && !mayLeave;
  const [dictating, setDictating] = useState(false);
  const [newKey] = useState(newId);
  // Kept beside the draft: words already being read when Close is tapped find it there too.
  const finishing = useNewDrafts(state => state.closing === newKey);
  const setClosing = useNewDrafts(state => state.setClosing);
  const navigation = useNavigation();
  const onFinished = (message: boolean) => {
    setClosing(null);
    // A message about the dictation stays on screen, with New around it. So does New under a screen opened meanwhile.
    if (!message && navigation.isFocused()) router.back();
  };
  // A second Close doesn't wait for words that are slow to come.
  const to = newBack(page, held, dictating && !finishing);
  const back = () => {
    if (to === 'close') router.back();
    else if (to === 'finish') setClosing(newKey);
    else if (to !== 'hold') setPage(to);
  };
  // The stack's own handling closes New, and gestureEnabled doesn't stop it; pages of options have their own.
  const waits = to === 'hold' || to === 'finish';
  const pressed = useEffectEvent(() => {
    // Back belongs to a screen opened over New.
    const mine = waits && navigation.isFocused();
    if (mine) back();
    return mine;
  });
  useEffect(() => {
    if (!waits) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => pressed());
    return () => listener.remove();
  }, [waits]);
  return (
    <FocusScope onBack={back}>
      {/* A sideways drag that starts on Create, a pick or a recent Session never presses it. */}
      <RowTouch style={styles.fill}><NewScreen newKey={newKey} page={page} setPage={setPage} dictating={dictating} setDictating={setDictating} finishing={finishing} onFinished={onFinished} onClose={back} /></RowTouch>
    </FocusScope>
  );
}
