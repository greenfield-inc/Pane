import { QueryClientProvider } from '@tanstack/react-query';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useIsFocused } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect, useState, type ReactNode } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { useActiveHost, useHostsStore } from '@/auth/hostsStore';
import { DaemonProvider, queryClient } from '@/daemon';
import { RemoteScreenLayer } from '@/features/remoteScreen/RemoteScreenLayer';
import { ReplyUploadsProvider } from '@/features/approvals/ReplyUploads';
import { ReplyVoiceProvider } from '@/features/approvals/ReplyVoice';
import { FloatingRecording } from '@/features/approvals/FloatingRecording';
import { AndroidChrome } from '@/features/app/AndroidChrome';
import { ReopenLastScreen } from '@/features/app/ReopenLastScreen';
import { CheatSheet } from '@/features/controller/CheatSheet';
import { ControllerInput } from '@/features/controller/ControllerInput';
import { FocusRing, hideRingOnTouch } from '@/features/controller/FocusRing';
import { AfterLaunch } from '@/features/launch/AfterLaunch';
import { LaunchCover } from '@/features/launch/LaunchCover';
import { useDuo } from '@/features/duo/duoStore';
import { LaunchReplay } from '@/features/launch/LaunchReplay';
import { useLaunchDark } from '@/features/launch/launchStore';
import { EdgeBack } from '@/features/layout/EdgeBack';
import { WideFrame } from '@/features/layout/WideFrame';
import { ScreenMotion } from '@/features/layout/ScreenMotion';
import { useShowsBack, useWideLayout } from '@/features/layout/wideLayout';
import { isOverlayRoute } from '@/features/app/reopenScreen';
import { RelayComputerSync } from '@/features/hosts/RelayComputerSync';
import { SharedCredentialSync } from '@/features/hosts/SharedCredentialSync';
import { NotificationTapRouter, NotifyAlertCleanup } from '@/features/notifications/NotificationRouting';
import { PushRegistrationSync } from '@/features/notifications/usePushSetup';
import { ShareIntake } from '@/features/receive/ShareIntake';
import { TerminalPrewarm } from '@/features/terminal/TerminalPrewarm';
import { HoldMenuRouter } from '@/features/widgets/HoldMenuRouter';
import { WidgetSnapshotSync } from '@/features/widgets/widgetSync';
import { useTheme } from '@/theme';
import { ActionMenuHost, ToastHost, useGlass } from '@/ui';
import { tapOutsideDismisses } from '@/ui/tapOutside';
import { ColumnActive } from '@/features/controller/focusContext';

void SplashScreen.preventAutoHideAsync();

export { RouteErrorBoundary as ErrorBoundary } from '@/features/app/RouteErrorBoundary';

export default function RootLayout() {
  const theme = useTheme();
  const launchDark = useLaunchDark();
  const hydrated = useHostsStore(state => state.hydrated);
  const hydrate = useHostsStore(state => state.hydrate);
  const activeHost = useActiveHost();

  // The native splash leaves when the launch cover (its twin, drawn here) is on screen, not when the
  // stores are read: hiding it before anything is drawn showed the window's bare background.
  useEffect(() => {
    void hydrate();
  }, [hydrate]);
  // The first screen has drawn two frames after the commit that mounted it.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (!hydrated) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setDrawn(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [hydrated]);

  // The window behind every screen: what shows under Android's navigation bar, behind a sheet's
  // corners and while a screen resizes. The build sets it dark once; it follows the theme here.
  const windowColor = theme.colors.background;
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(windowColor).catch(() => undefined);
  }, [windowColor]);

  const base = theme.scheme === 'dark' ? DarkTheme : DefaultTheme;
  const navigationTheme = {
    ...base,
    colors: {
      ...base.colors,
      primary: theme.colors.accentText,
      background: theme.colors.background,
      card: theme.colors.surface,
      text: theme.colors.text,
      border: theme.colors.border,
    },
  };

  return (
    <GestureHandlerRootView style={{ flex: 1 }} onStartShouldSetResponderCapture={hideRingOnTouch} {...tapOutsideDismisses}>
      {/* Light icons over the launch's dark (the cover, Launch D) in any theme; then the theme's own
          base decides, not the system's: Folio stays light with the phone in dark. */}
      <StatusBar style={launchDark || theme.scheme === 'dark' ? 'light' : 'dark'} />
      {hydrated ? (
        <QueryClientProvider client={queryClient}>
          <ThemeProvider value={navigationTheme}>
            {/* Android: a swipe from the window's left edge is Back, also with 3-button navigation. */}
            <EdgeBack>
            {activeHost ? (
              <>
                <DaemonProvider key={activeHost.id} profile={activeHost}>
                  {/* Above the screens, so leaving an approval keeps the words being dictated and the files being copied to it. */}
                  <ReplyVoiceProvider>
                    <ReplyUploadsProvider>
                      <WideFrame>
                        <RootStack signedIn />
                      </WideFrame>
                      <FloatingRecording />
                      <RemoteScreenLayer />
                    </ReplyUploadsProvider>
                  </ReplyVoiceProvider>
                  <TerminalPrewarm />
                  <NotifyAlertCleanup />
                  <RelayComputerSync />
                </DaemonProvider>
                <ReopenLastScreen hostId={activeHost.id} />
                {/* Background upkeep starts once the first screen is up, so it never delays it. */}
                <AfterLaunch>
                  <SharedCredentialSync />
                  <PushRegistrationSync />
                </AfterLaunch>
              </>
            ) : (
              <RootStack signedIn={false} />
            )}
            </EdgeBack>
            <FocusRing scope="" />
            <ControllerInput />
            <CheatSheet />
            <NotificationTapRouter />
            <HoldMenuRouter />
            <AfterLaunch>
              <WidgetSnapshotSync />
            </AfterLaunch>
            {/* Over every screen: the app's one toast, and Android's long-press menu. */}
            <ToastHost />
            <ActionMenuHost />
            <ShareIntake signedIn={!!activeHost} />
            <AndroidChrome />
            {/* The machine menu's logo replays Launch D over everything, toasts and menus included. */}
            <LaunchReplay />
          </ThemeProvider>
        </QueryClientProvider>
      ) : null}
      {/* The splash screen's twin, over everything from the first frame until the first screen has drawn. */}
      <LaunchCover ready={drawn} />
    </GestureHandlerRootView>
  );
}

function RootStack({ signedIn }: { signedIn: boolean }) {
  const theme = useTheme();
  // Beside the docked Home, a screen opened over "Nothing open" has nothing to go back to.
  const headerBackVisible = useShowsBack() || !signedIn;
  // Settings screens sit on the grouped page color, header included.
  const grouped = { headerStyle: { backgroundColor: theme.colors.grouped }, headerShadowVisible: false, contentStyle: { backgroundColor: theme.colors.grouped } };
  // Sheets are glass (Layers, muted): the screen behind shows through, stepped back (ScreenMotion).
  const glass = useGlass();
  const sheet = { presentation: 'formSheet', sheetGrabberVisible: true, sheetCornerRadius: theme.radius.hero, headerShown: false, contentStyle: { backgroundColor: glass.style.backgroundColor } } as const;
  // Beside the docked Home, a screen that replaces another fades the old one out while the new one slides in (ScreenMotion).
  const wide = useWideLayout(state => state.wide);
  // On the unfolded Duo a Session takes the last one's place at once.
  const duo = useDuo(state => state.active);
  return (
    // Swipe back from anywhere on the screen, not only the left edge.
    <Stack screenOptions={{ fullScreenGestureEnabled: true, headerBackButtonDisplayMode: 'minimal', headerBackVisible, ...(wide ? { animation: 'fade' } : null) }} screenLayout={({ children, route }) => <OnScreen routeKey={route.key} name={route.name}>{children}</OnScreen>}>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="connect" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={signedIn}>
        {/* The Sessions list is home; it draws its own header. */}
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="settings" options={{ title: 'Settings', headerLargeTitle: true, ...grouped }} />
        <Stack.Screen name="settings/theme" options={{ title: 'Theme', ...grouped }} />
        <Stack.Screen name="settings/notifications" options={{ title: 'Notifications', ...grouped }} />
        <Stack.Screen name="settings/shortcuts" options={{ title: 'Shortcuts', ...grouped }} />
        <Stack.Screen name="settings/shortcut" options={{ presentation: 'modal', title: 'Edit shortcut' }} />
        <Stack.Screen name="settings/voice" options={{ title: 'Voice', ...grouped }} />
        <Stack.Screen name="settings/glasses" options={{ title: 'Glasses', ...grouped }} />
        <Stack.Screen name="settings/controller" options={{ title: 'Controller', ...grouped }} />
        <Stack.Screen name="machine/[key]" options={{ title: '', ...grouped }} />
        <Stack.Screen
          name="machine/connect"
          options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
        />
        {/* The terminal draws the PWA's top bar itself. */}
        <Stack.Screen name="pane/[paneId]/index" options={{ headerShown: false }} />
        <Stack.Screen
          name="pane/[paneId]/permission"
          options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
        />
        <Stack.Screen
          name="pane/[paneId]/new-panel"
          options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
        />
        <Stack.Screen name="session/[sessionId]" options={{ headerShown: false, ...(duo ? { animation: 'none' } : null) }} />
        {/* An approval as the first tab of its Session's tabs; draws its own bar. */}
        <Stack.Screen name="approval/[notifyId]" options={{ headerShown: false }} />
        {/* Autopilot: its chat, an approval full screen, and a document full screen; each draws its own bar. */}
        <Stack.Screen name="autopilot/index" options={{ headerShown: false }} />
        <Stack.Screen name="autopilot/item/[notifyId]" options={{ headerShown: false }} />
        <Stack.Screen name="autopilot/doc" options={{ headerShown: false }} />
        {/* A Session's or an approval's files, full screen and dark. A sideways drag moves between files, so only the left edge swipes back. */}
        <Stack.Screen name="viewer" options={{ headerShown: false, fullScreenGestureEnabled: false }} />
        {/* New, full screen; draws its own bar. It rises like a sheet and closes the same way. */}
        <Stack.Screen name="new" options={{ headerShown: false, animation: wide ? 'fade' : 'slide_from_bottom' }} />
        {/* Home's machine menu: which machines it lists, and the way to everything that isn't a Session. */}
        <Stack.Screen
          name="menu"
          options={{ ...sheet, sheetAllowedDetents: [0.7, 1] }}
        />
        {/* A Session Group's page, from its tile or its name on Home. */}
        <Stack.Screen name="group/[groupId]" options={{ title: '', headerBackTitle: 'Sessions', headerBackButtonDisplayMode: 'default', headerShadowVisible: false, headerStyle: { backgroundColor: theme.colors.background } }} />
        {/* What waits on you, from Home's Approvals button; draws its own bar. */}
        <Stack.Screen name="approvals" options={{ headerShown: false }} />
        <Stack.Screen
          name="sort-approvals"
          options={{ ...sheet, sheetAllowedDetents: 'fitToContents' }}
        />
        {/* A controller's − : the Recent switcher. */}
        <Stack.Screen
          name="recent"
          options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }}
        />
        {/* Hold › Snooze until… on a Session row: type when it comes back. */}
        <Stack.Screen
          name="snooze"
          options={{ ...sheet, sheetAllowedDetents: [0.75, 1] }}
        />
        {/* What another app shared into Pane: pick the Pane or Session it goes to. */}
        <Stack.Screen
          name="share"
          options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }}
        />
        {/* Stale and Done today, from Approvals and Home's machine menu. */}
        <Stack.Screen name="history" options={{ title: 'History', headerLargeTitle: true }} />
        {/* Panes and repositories, from Home's machine menu, and its Sessions, Repositories and Archived. Rows leave the left edge to swipe-back. */}
        <Stack.Screen name="panes/index" options={{ title: 'Panes and repositories', ...grouped }} />
        <Stack.Screen name="panes/[section]" options={{ title: '' }} />
        <Stack.Screen name="hosts/new" options={{ title: 'Add a computer', ...grouped }} />
        <Stack.Screen name="hosts/add" options={{ presentation: 'modal', title: 'Add with a code' }} />
        <Stack.Screen name="computers" options={{ title: 'Your computers', ...grouped }} />
      </Stack.Protected>
      <Stack.Screen name="scan" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="pair" options={{ presentation: 'modal', title: 'Connect to host' }} />
      {/* Notification taps, pane links and another computer's rows; works signed in or out. No animation: iOS would dim Home and hold the next screen back until it ended. */}
      <Stack.Screen name="open" options={{ presentation: 'transparentModal', animation: 'none', headerShown: false }} />
    </Stack>
  );
}

/**
 * A screen under the one in view (or under a sheet) keeps its controls out of the controller's reach.
 * Screens (not sheets or modals) move with round 2's motion.
 */
function OnScreen({ routeKey, name, children }: { routeKey: string; name: string; children: ReactNode }) {
  return <ColumnActive value={useIsFocused()}>{isOverlayRoute(name) ? children : <ScreenMotion routeKey={routeKey}>{children}</ScreenMotion>}</ColumnActive>;
}
