import { useIsMutating } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CREATE_ON_MACHINE } from '@/daemon/machines';
import { FocusScope } from '@/features/controller/FocusScope';
import { useMachinePrefs, type NewKind } from '@/features/machines/machinePrefs';
import { MachineMark } from '@/features/machines/MachineMark';
import { useMachines } from '@/features/machines/useMachines';
import { creatable, machineDetail, reachable, startMachine } from '@/features/newSession/newMachine';
import { newPaneDraft, NewPane } from '@/features/newSession/NewPane';
import { BarButton } from '@/features/newSession/NewParts';
import { newSessionDraft, NewSession, type NewPage } from '@/features/newSession/NewSession';
import { PickerSheet } from '@/features/newSession/PickerSheet';
import { Notice } from '@/features/panes/PaneKit';
import { useSessions } from '@/features/sessions/hooks';
import { useTheme } from '@/theme';
import { BottomGap, KeyboardAvoider, pageStyle, Segments } from '@/ui';
import { SHEET_MAX_WIDTH } from '@/ui/Sheet';

type NewParams = {
  kind?: NewKind;
  /** A repository's own +, on the machine the phone is on. */
  projectId?: string;
  /** The machine a link names. */
  host?: string;
  /** The Session New was opened from, on the machine the phone is on. */
  sessionId?: string;
};

/**
 * New, full screen: a Session or a Pane, on any machine this phone can create on. It mirrors the
 * desktop's New Session page (CreateNewPage.tsx), whose rules it shares (shared/newSession). What is
 * written and picked lives here, so it outlives a change of machine, of Session or Pane, and a
 * create that fails. Create goes straight to the picked machine; then the phone switches there and
 * opens what it made.
 */
function NewScreen({ page, setPage }: { page: NewPage; setPage: (page: NewPage) => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<NewParams>();
  const machines = useMachines();
  const { lastNew, newKind, newTo, setLastNew, setNewKind } = useMachinePrefs();
  const here = params.projectId !== undefined || params.sessionId !== undefined;
  const [pickedKey, setPickedKey] = useState(() => startMachine(machines, { named: params.host, last: lastNew, here }));
  const usable = creatable(machines);
  const machine = usable.find(candidate => candidate.key === pickedKey) ?? usable.find(candidate => candidate.current) ?? usable[0];
  const [kind, setKind] = useState<NewKind>(params.kind ?? newKind);
  const [pickingMachine, setPickingMachine] = useState(false);
  const [session, setSession] = useState(() => newSessionDraft(newTo));
  const [pane, setPane] = useState(() => {
    const current = machines.find(candidate => candidate.current);
    return newPaneDraft(params.projectId && current ? { machineKey: current.key, id: Number(params.projectId) } : undefined);
  });
  const openedFrom = useSessions().data?.sessions.find(candidate => candidate.id === params.sessionId);
  // While a create is in flight the screen stays (no Close, no swipe back), so its answer still opens what it made.
  const creating = useIsMutating({ mutationKey: CREATE_ON_MACHINE }) > 0;

  const open = (target: { paneId: string } | { sessionId: string }, leave: boolean) => {
    if (!machine) return;
    const go = leave ? router.replace : router.push;
    // `/open` switches to another machine first, then opens it there.
    if (!machine.current) go({ pathname: '/open', params: { host: machine.key, ...target } });
    else if ('paneId' in target) go({ pathname: '/pane/[paneId]', params: { paneId: target.paneId } });
    else go({ pathname: '/session/[sessionId]', params: { sessionId: target.sessionId } });
  };
  const created = (target: { paneId: string } | { sessionId: string }) => {
    if (!machine) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setLastNew(machine.key);
    setNewKind(kind);
    open(target, true);
  };
  const started = session.text.trim().length > 0 || session.images.length > 0;
  const shared = machine?.profile ? { machine: { ...machine, profile: machine.profile }, onPickMachine: () => setPickingMachine(true) } : null;

  return (
    <KeyboardAvoider testID="new-sheet" style={[styles.fill, pageStyle(theme.colors), { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      {/* A swipe back closes New: not while it creates, nor from a page of options, where it would drop the draft. */}
      <Stack.Screen options={{ gestureEnabled: !creating && page === 'main' }} />
      {page === 'main' ? (
        <View style={styles.bar}>
          <BarButton testID="new-cancel" label="Close" ios="xmark" android="close" disabled={creating} onPress={() => router.back()} />
          <View style={styles.fill}>
            <Segments<NewKind> testIDPrefix="new-kind" selected={kind} onSelect={creating ? undefined : setKind} items={[{ id: 'session', title: 'Session' }, { id: 'pane', title: 'Pane' }]} />
          </View>
          <BarButton testID="new-options" label={kind === 'session' ? 'Session options' : 'Pane options'} ios="slider.horizontal.3" android="tune" disabled={creating || !shared} onPress={() => setPage('options')} />
        </View>
      ) : null}
      {!shared ? <View style={[styles.fill, styles.none]}><Notice testID="new-no-machine" message="This phone can only watch your computers, so it can’t create anything on them." /></View> : kind === 'session' ? (
        <NewSession {...shared} draft={session} setDraft={setSession} page={page} setPage={setPage}
          onCreated={sessionId => created({ sessionId })}
          // With something written, New stays under the Session it opens, so going back finds it.
          onOpenRecent={sessionId => open({ sessionId }, !started)} />
      ) : (
        <NewPane {...shared} draft={pane} setDraft={setPane} options={page !== 'main'} onCloseOptions={() => setPage('main')}
          session={openedFrom && shared.machine.current ? { id: openedFrom.id, name: openedFrom.name } : undefined}
          onCreated={paneId => created({ paneId })} />
      )}
      <PickerSheet testID="new-machine-sheet" title="Run on" visible={pickingMachine} onClose={() => setPickingMachine(false)} selected={machine?.key} onPick={setPickedKey}
        options={machines.filter(candidate => candidate.profile).map(candidate => ({
          key: candidate.key, title: candidate.name, detail: machineDetail(candidate, lastNew), disabled: candidate.readOnly || !reachable(candidate),
          leading: <View style={styles.mark}><MachineMark os={candidate.os} slot={candidate.slot} state={candidate.state} /></View>,
        }))} />
      <BottomGap />
    </KeyboardAvoider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  bar: { width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 52, paddingHorizontal: 8 },
  none: { padding: 16 },
  mark: { width: 28, alignItems: 'center' },
});

const PAGE_UNDER = { main: null, options: 'main', behavior: 'options' } as const satisfies Record<NewPage, NewPage | null>;

/** A controller stays inside New while it is open; B goes back a page, then closes it. */
export default function NewRoute() {
  const [page, setPage] = useState<NewPage>('main');
  const creating = useIsMutating({ mutationKey: CREATE_ON_MACHINE }) > 0;
  const back = () => {
    const under = PAGE_UNDER[page];
    if (under) setPage(under);
    else if (!creating) router.back();
  };
  return <FocusScope onBack={back}><NewScreen page={page} setPage={setPage} /></FocusScope>;
}
