import * as Clipboard from 'expo-clipboard';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { WebViewMessageEvent } from 'react-native-webview';

import { isRelayProfile, relayStatus } from '@shared/remoteClient';
import { REMOTE_SCREEN_COMMANDS, type RemoteScreenPermissions } from '@shared/types/remoteScreen';

import { machineSocketBase, relayStatusFetch } from '@/daemon/direct/checkedAddress';
import { directBase } from '@/daemon/direct/directRoute';
import { sameNetworkBase } from '@/daemon/direct/sameNetwork';
import { useDaemon } from '@/daemon';
import { useKeyboardEnd } from '@/features/layout/useKeyboardEnd';
import { DictationSheets, useDictationSheets } from '@/features/voice/DictationSheets';
import { useVoiceDictation } from '@/features/voice/useVoiceDictation';
import { VoiceAudio } from '@/features/voice/VoiceAudio';
import { useTheme } from '@/theme';
import { Button, Glass, Icon, pressedOpacity, Text } from '@/ui';
import { showToast } from '@/ui/toast';
import { WebView } from '@/ui/WebView';

import type { Modifier } from './screenKeys';
import type { PageCommand, PageEvent } from './screenPage';
import { screenHtml } from './screenHtml.generated';
import {
  autoSharpness, cardText, decodeLine, decodeOpen, endedOutcome, RECONNECT_EVERY_MS, RECONNECT_FOR_MS,
  refusedCard, screenRoute, screenUrl, unreachableCard, type ScreenCard,
} from './screenSession';
import { useRemoteScreen } from './screenStore';

const MINI_WIDTH = 184;
const KEY_ROW_HEIGHT = 48;
const KEY_ROW: Array<{ label: string; code: string; name: string } | { label: string; modifier: Modifier; name: string }> = [
  { label: 'esc', code: 'Escape', name: 'Escape' },
  { label: 'tab', code: 'Tab', name: 'Tab' },
  { label: '⌘', modifier: 'MetaLeft', name: 'Command' },
  { label: '⌥', modifier: 'AltLeft', name: 'Option' },
  { label: '⌃', modifier: 'ControlLeft', name: 'Control' },
  { label: '←', code: 'ArrowLeft', name: 'Left arrow' },
  { label: '↑', code: 'ArrowUp', name: 'Up arrow' },
  { label: '↓', code: 'ArrowDown', name: 'Down arrow' },
  { label: '→', code: 'ArrowRight', name: 'Right arrow' },
];
const set = useRemoteScreen.setState;

/**
 * The computer's screen on this phone (docs/REMOTE_SCREEN.md, way in sections 2 to 6): full screen
 * edge to edge with one faint button, or a small picture over the chat; the cards when it can't
 * open; and "Lost" while it reconnects. One web view plays it in both sizes, so minimizing keeps
 * the stream. It lives above the screens, inside the computer's DaemonProvider.
 */
export function RemoteScreenLayer() {
  const { client, profile, connection } = useDaemon();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { request, open, phase, mode, card, zoom, sharpness, route, aspect, readout } = useRemoteScreen();
  const web = useRef<WebView>(null);
  const loaded = useRef(false);
  const lostAt = useRef<number | null>(null);
  const [menu, setMenu] = useState(false);
  // The typing box in the page has focus (so the phone's keyboard is up, or a paired one types there), and the row's held modifiers.
  const [typing, setTyping] = useState(false);
  const [sticky, setSticky] = useState<Modifier[]>([]);
  const keyboard = useKeyboardEnd();
  const name = profile.label;
  const full = open && mode === 'full';

  const command = (next: PageCommand) => web.current?.injectJavaScript(`window.paneScreen(${JSON.stringify(next)});true;`);
  const close = (next: ScreenCard | null = null) => {
    command({ t: 'close' });
    loaded.current = false;
    lostAt.current = null;
    setMenu(false);
    set({ open: false, phase: 'opening', mode: 'full', zoom: 1, card: next });
  };

  /** Asks the computer for a ticket and opens the stream on the route its other requests take. */
  const connect = useEffectEvent(async () => {
    let result;
    try {
      result = decodeOpen(await client.invoke(REMOTE_SCREEN_COMMANDS.open, []));
    } catch (error) {
      if (useRemoteScreen.getState().phase !== 'lost') close(refusedCard(error, name));
      return;
    }
    if (!result || !result.ok) {
      close({ kind: 'problem', title: `Couldn’t open ${name}’s screen`, message: result?.message ?? 'Update Pane on the computer, then try again.' });
      return;
    }
    const picked = screenRoute(profile, { sameNetwork: sameNetworkBase, direct: directBase });
    let base;
    try {
      base = await machineSocketBase(profile, picked.base);
    } catch (error) {
      if (useRemoteScreen.getState().phase !== 'lost') close(refusedCard(error, name));
      return;
    }
    const state = useRemoteScreen.getState();
    // Lower sharpness by itself away from home; a tap on Full sharpness keeps full for this screen.
    const nextSharpness = state.phase === 'lost' && state.sharpness === 'full' ? 'full' : autoSharpness(picked.route);
    set({ route: picked.route, sharpness: nextSharpness });
    command({ t: 'open', url: screenUrl(base, result.ticket), sharpness: nextSharpness, debug: state.readout, route: picked.route });
  });

  /** The screen button: a computer that can't be reached gets its card at once; one that can opens. */
  const start = useEffectEvent(async () => {
    if (connection.status !== 'connected' && connection.status !== 'local') {
      const status = isRelayProfile(profile) ? await relayStatus(relayStatusFetch, profile) : null;
      set({ card: unreachableCard(status, useRemoteScreen.getState().lastEnd[profile.id] ?? null) });
      return;
    }
    set({ open: true, phase: 'opening', mode: 'full', card: null });
    if (loaded.current) void connect();
  });
  useEffect(() => {
    if (request > 0) void start();
  }, [request]);

  // While lost, try again every 2 s for a minute.
  const retry = useEffectEvent(() => {
    if (lostAt.current !== null && Date.now() - lostAt.current > RECONNECT_FOR_MS) {
      close({ kind: 'problem', title: `Couldn’t reconnect to ${name}`, message: 'Pane tried for a minute. Check that it’s awake and online, then try again.' });
      return;
    }
    void connect();
  });
  useEffect(() => {
    if (phase !== 'lost') return;
    const timer = setInterval(retry, RECONNECT_EVERY_MS);
    return () => clearInterval(timer);
  }, [phase]);

  // The readout switch reaches an open screen at once.
  useEffect(() => {
    if (open && loaded.current) command({ t: 'debug', on: readout, route });
  }, [open, readout, route]);

  const onMessage = (event: WebViewMessageEvent) => {
    let message: PageEvent;
    try {
      message = JSON.parse(event.nativeEvent.data) as PageEvent;
    } catch {
      return;
    }
    const state = useRemoteScreen.getState();
    if (message.t === 'zoom') set({ zoom: message.level });
    else if (message.t === 'typing') setTyping(message.on);
    else if (message.t === 'sticky') setSticky(message.modifiers);
    else if (message.t === 'closed') {
      if (state.phase === 'live') {
        lostAt.current = Date.now();
        set({ phase: 'lost' });
      } else if (state.phase !== 'lost') {
        close({ kind: 'problem', title: `Couldn’t open ${name}’s screen`, message: 'The connection closed before the screen opened.' });
      }
    } else if (message.t === 'line') {
      const line = decodeLine(message.line);
      if (!line) return;
      if (line.t === 'hello') {
        lostAt.current = null;
        set({ phase: 'live', card: null, aspect: line.width / Math.max(1, line.height) });
      } else if (line.t === 'status') {
        const ready = line.permissions.screenRecording && line.permissions.accessibility;
        set(ready ? { card: null } : { phase: 'setup', card: { kind: line.away ? 'away' : 'setup', permissions: line.permissions } });
      } else {
        set({ lastEnd: { ...state.lastEnd, [profile.id]: line.reason } });
        const outcome = endedOutcome(line, name, new Date());
        if ('toast' in outcome) {
          close();
          showToast({ message: outcome.toast });
        } else close(outcome.card);
      }
    }
  };

  const voice = useVoiceDictation((words) => {
    // Words land in the field on the Mac; it never presses Return for you.
    if (words) command({ t: 'text', text: words });
  }, { stopsOnSilence: false });
  const dictation = useDictationSheets();
  const speak = () => {
    setMenu(false);
    if (voice.available) voice.toggle();
    else if (voice.loaded) dictation.openSetup();
  };
  const paste = async () => {
    setMenu(false);
    const text = await Clipboard.getStringAsync().catch(() => '');
    if (text) command({ t: 'text', text });
    else showToast({ message: 'Nothing to paste: copy something on this phone first.' });
  };
  const minimize = () => {
    setMenu(false);
    command({ t: 'mini', on: true });
    set({ mode: 'mini' });
  };
  const restore = () => {
    command({ t: 'mini', on: false });
    set({ mode: 'full' });
  };
  const zoomed = zoom > 1.05;
  const listening = voice.phase === 'listening' || voice.phase === 'starting';

  const miniHeight = MINI_WIDTH / aspect;
  const frame = !open ? styles.hidden
    : mode === 'mini' ? [styles.mini, { top: insets.top + 8, right: insets.right + 12, width: MINI_WIDTH, height: miniHeight, borderColor: theme.colors.border }]
      : StyleSheet.absoluteFill;
  const showPicture = open && phase !== 'opening' && phase !== 'setup';
  // The key row rides on the phone's own keyboard; a paired keyboard brings up none, and needs no row.
  const keyRow = full && showPicture && typing && keyboard > 0;
  const covered = keyRow ? keyboard + KEY_ROW_HEIGHT : 0;
  // The menu and keyboard buttons ride above the phone's keyboard, so it can always be put away again.
  const cornerBottom = keyboard > 0 ? keyboard + (keyRow ? KEY_ROW_HEIGHT : 0) + 8 : Math.max(16, insets.bottom + 8);
  useEffect(() => {
    if (loaded.current) command({ t: 'covered', bottom: covered });
  }, [covered]);

  return (
    <>
      {voice.audio ? <VoiceAudio {...voice.audio} /> : null}
      <DictationSheets sheets={dictation} voice={voice} />
      {full && showPicture ? <StatusBar hidden /> : null}
      {open ? (
        <View testID={mode === 'mini' ? 'screen-mini' : 'screen-full'} pointerEvents={showPicture ? 'box-none' : 'none'}
          style={[frame, styles.layer, { backgroundColor: theme.colors.deviceScreen, opacity: showPicture ? 1 : 0 }]}>
          <WebView
            ref={web}
            testID="screen-webview"
            source={{ html: screenHtml, baseUrl: 'http://localhost/' }}
            originWhitelist={['http://localhost*', 'about:*']}
            onShouldStartLoadWithRequest={next => next.url.startsWith('about:') || next.url.startsWith('http://localhost')}
            onLoadEnd={() => {
              if (loaded.current) return;
              loaded.current = true;
              void connect();
            }}
            onMessage={onMessage}
            onContentProcessDidTerminate={() => close({ kind: 'problem', title: `${name}’s screen stopped`, message: 'iOS closed the player. Try again.' })}
            style={[styles.fill, { backgroundColor: theme.colors.deviceScreen }]}
            containerStyle={{ backgroundColor: theme.colors.deviceScreen }}
            scrollEnabled={false}
            bounces={false}
            overScrollMode="never"
            hideKeyboardAccessoryView
            keyboardDisplayRequiresUserAction={false}
            allowsLinkPreview={false}
            textInteractionEnabled={false}
            setBuiltInZoomControls={false}
            mediaPlaybackRequiresUserAction={false}
            webviewDebuggingEnabled={__DEV__}
          />
          {mode === 'mini' ? (
            <>
              <Pressable testID="screen-mini-open" accessibilityRole="button" accessibilityLabel={`Back to ${name}’s screen`} onPress={restore} style={StyleSheet.absoluteFill} />
              <Pressable testID="screen-mini-close" accessibilityRole="button" accessibilityLabel={`Disconnect from ${name}`} onPress={() => close()} hitSlop={8} style={styles.miniClose}>
                <Glass style={styles.miniCloseGlass}><Icon ios="xmark" android="close" size={11} /></Glass>
              </Pressable>
            </>
          ) : null}
          {full && showPicture ? (
            <View pointerEvents="box-none" style={[styles.corner, { left: Math.max(16, insets.left + 8), bottom: cornerBottom }]}>
              {menu ? (
                <Glass style={styles.menu} testID="screen-menu">
                  {zoomed ? <MenuRow testID="screen-whole" label="Whole screen" ios="arrow.down.right.and.arrow.up.left" android="fullscreen_exit" onPress={() => { setMenu(false); command({ t: 'whole' }); }} /> : null}
                  <MenuRow testID="screen-minimize" label="Minimize" ios="pip.enter" android="picture_in_picture" onPress={minimize} />
                  <MenuRow testID="screen-speak" label={listening ? 'Stop speaking' : 'Speak'} ios="mic" android="mic" onPress={speak} />
                  <MenuRow testID="screen-paste" label="Paste" ios="doc.on.clipboard" android="content_paste" onPress={() => void paste()} />
                  {zoomed ? null : <MenuRow testID="screen-right-click" label="Right-click" ios="computermouse" android="mouse" onPress={() => { setMenu(false); command({ t: 'rightClick' }); }} />}
                  {sharpness === 'half' ? <MenuRow testID="screen-full-sharpness" label="Full sharpness" ios="sparkles" android="hd" onPress={() => { setMenu(false); set({ sharpness: 'full' }); command({ t: 'sharpness', value: 'full' }); }} /> : null}
                </Glass>
              ) : null}
              <View style={styles.buttonRow}>
                <Pressable testID="screen-button" accessibilityRole="button" accessibilityLabel={menu ? 'Close the menu' : `${name}’s screen: menu. Hold to speak.`}
                  onPress={() => setMenu(!menu)} onLongPress={() => { if (voice.available) voice.hold(); }} onPressOut={() => { if (voice.phase === 'listening') voice.release(); }}
                  style={({ pressed }) => ({ opacity: pressedOpacity(pressed) * (menu || listening ? 1 : 0.7) })}>
                  <Glass style={styles.faint}>
                    {menu ? <Icon ios="xmark" android="close" size={16} />
                      : zoomed ? <Text variant="footnote" style={styles.zoomLabel}>{`${Math.round(zoom * 10) / 10}×`}</Text>
                        : <Icon ios="ellipsis" android="more_horiz" size={18} />}
                  </Glass>
                </Pressable>
                <Pressable testID="screen-keyboard" accessibilityRole="button" accessibilityLabel={typing ? 'Hide the keyboard' : 'Show the keyboard'}
                  onPress={() => command({ t: 'keyboard', on: !typing })}
                  style={({ pressed }) => ({ opacity: pressedOpacity(pressed) * (typing ? 1 : 0.7) })}>
                  <Glass style={styles.faint}>
                    <Icon ios={typing ? 'keyboard.chevron.compact.down' : 'keyboard'} android={typing ? 'keyboard_hide' : 'keyboard'} size={18} />
                  </Glass>
                </Pressable>
                {listening ? (
                  <Glass style={styles.speaking} testID="screen-speaking">
                    <Icon ios="waveform" android="graphic_eq" size={16} />
                    <Text variant="callout" numberOfLines={1} style={styles.speakingText}>{voice.preview || 'Listening'}</Text>
                    <Text variant="footnote" tone="secondary">{voice.phase === 'listening' ? 'Let go or tap Stop when done' : 'Starting'}</Text>
                  </Glass>
                ) : null}
              </View>
            </View>
          ) : null}
          {keyRow ? (
            <View testID="screen-key-row" style={[styles.keyRow, { bottom: keyboard, paddingLeft: insets.left + 8, paddingRight: insets.right + 8, backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
              {KEY_ROW.map(item => {
                const on = 'modifier' in item && sticky.includes(item.modifier);
                return (
                  <Pressable key={item.label} testID={`screen-key-${item.name.toLowerCase().replaceAll(' ', '-')}`} accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{ selected: on }}
                    onPress={() => command('modifier' in item ? { t: 'sticky', modifier: item.modifier } : { t: 'press', code: item.code })}
                    style={({ pressed }) => [styles.key, { backgroundColor: on ? theme.colors.accent : theme.colors.surfaceRaised, opacity: pressedOpacity(pressed) }]}>
                    <Text variant="callout" style={on ? { color: theme.colors.onAccent } : null}>{item.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          {full && phase === 'lost' ? (
            <View testID="screen-lost" style={[StyleSheet.absoluteFill, styles.lost, { backgroundColor: theme.colors.scrim }]}>
              <Glass style={styles.lostCard}>
                <Icon ios="wifi.slash" android="wifi_off" size={28} />
                <Text variant="title" style={styles.center}>{`Lost ${name}`}</Text>
                <Text variant="callout" tone="secondary" style={styles.center}>Reconnecting by itself. Your windows stay as they are.</Text>
                <Button testID="screen-lost-back" title="Back to chat" variant="secondary" pill onPress={() => close()} />
              </Glass>
            </View>
          ) : null}
        </View>
      ) : null}
      {card ? <ScreenCardModal card={card} name={name} onAction={(again) => {
        if (again) useRemoteScreen.setState(state => ({ request: state.request + 1, card: null }));
        else close();
      }} /> : null}
    </>
  );
}

function MenuRow({ testID, label, ios, android, onPress }: { testID: string; label: string; ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android']; onPress: () => void }) {
  return (
    <Pressable testID={testID} accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.menuRow, { opacity: pressedOpacity(pressed) }]}>
      <Icon ios={ios} android={android} size={18} />
      <Text variant="body">{label}</Text>
    </Pressable>
  );
}

/** The card under the screen button (way in, sections 2 and 6). Waiting on setup, it ticks along with the Mac. */
function ScreenCardModal({ card, name, onAction }: { card: ScreenCard; name: string; onAction: (again: boolean) => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const text = cardText(card, name);
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => onAction(false)}>
      <Pressable testID="screen-card-backdrop" accessibilityLabel="Close" onPress={() => onAction(false)} style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.scrim }]} />
      <View testID={`screen-card-${card.kind}`} style={[styles.card, { top: insets.top + 56, left: Math.max(12, insets.left + 12), backgroundColor: theme.colors.surface }]}>
        <Text variant="headline">{text.title}</Text>
        <Text variant="callout" tone="secondary">{text.body}</Text>
        {card.kind === 'setup' || card.kind === 'away' ? <Switches permissions={card.permissions} waiting={card.kind === 'setup'} /> : null}
        {text.action ? <Button testID="screen-card-action" title={text.action} pill onPress={() => onAction(text.action === 'Try again')} /> : null}
      </View>
    </Modal>
  );
}

function Switches({ permissions, waiting }: { permissions: RemoteScreenPermissions; waiting: boolean }) {
  const theme = useTheme();
  const row = (label: string, on: boolean, testID: string) => (
    <View testID={testID} style={styles.switchRow}>
      {on ? <Icon ios="checkmark.circle.fill" android="check_circle" size={20} color={theme.colors.success} />
        : waiting ? <ActivityIndicator size="small" /> : <Icon ios="circle" android="radio_button_unchecked" size={20} color={theme.colors.textMuted} />}
      <Text variant="body" style={styles.switchLabel}>{label}</Text>
      <Text variant="callout" tone="secondary">{on ? 'On' : waiting ? 'Waiting' : 'Off'}</Text>
    </View>
  );
  return (
    <View style={[styles.switches, { borderColor: theme.colors.border }]}>
      {row('Screen Recording', permissions.screenRecording, 'screen-switch-recording')}
      {row('Accessibility', permissions.accessibility, 'screen-switch-accessibility')}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
  layer: { position: 'absolute', zIndex: 1000, elevation: 1000, overflow: 'hidden' },
  mini: { position: 'absolute', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  miniClose: { position: 'absolute', left: 6, top: 6 },
  miniCloseGlass: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  corner: { position: 'absolute', gap: 10 },
  keyRow: { position: 'absolute', left: 0, right: 0, height: KEY_ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 6, borderTopWidth: StyleSheet.hairlineWidth },
  key: { flex: 1, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  buttonRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  faint: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  zoomLabel: { fontWeight: '600' },
  menu: { borderRadius: 16, paddingVertical: 6, minWidth: 200 },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  speaking: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 44, borderRadius: 22, paddingHorizontal: 16, maxWidth: 420 },
  speakingText: { flexShrink: 1 },
  lost: { alignItems: 'center', justifyContent: 'center' },
  lostCard: { alignItems: 'center', gap: 12, padding: 24, borderRadius: 24, maxWidth: 420 },
  center: { textAlign: 'center' },
  card: { position: 'absolute', width: 340, maxWidth: '92%', borderRadius: 20, padding: 18, gap: 12 },
  switches: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  switchLabel: { flex: 1 },
});
