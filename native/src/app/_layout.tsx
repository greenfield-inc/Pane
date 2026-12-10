import { QueryClientProvider } from '@tanstack/react-query';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useIsFocused } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { use, useEffect, useState, type ReactNode } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useActiveHost, useHostsStore } from '@/auth/hostsStore';
import { DaemonProvider, queryClient } from '@/daemon';
import { AndroidChrome } from '@/features/app/AndroidChrome';
import { ReopenLastScreen } from '@/features/app/ReopenLastScreen';
import { CheatSheet } from '@/features/controller/CheatSheet';
import { ControllerInput } from '@/features/controller/ControllerInput';
import { FocusRing, hideRingOnTouch } from '@/features/controller/FocusRing';
import { AfterLaunch } from '@/features/launch/AfterLaunch';
import { LaunchCover } from '@/features/launch/LaunchCover';
import { LaunchReplay } from '@/features/launch/LaunchReplay';
import { useLaunchDark } from '@/features/launch/launchStore';
import { EdgeBack } from '@/features/layout/EdgeBack';
import { WideFrame } from '@/features/layout/WideFrame';
import { ScreenMotion } from '@/features/layout/ScreenMotion';
import { StatusColumnHeader } from '@/features/layout/StatusColumnHeader';
import { LandingWidth, useShowsBack, useWideLayout } from '@/features/layout/wideLayout';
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
import { ActionMenuHost, SafeAreaSides, ToastHost, useGlass } from '@/ui';
import { hasStatusColumn, routeSides } from '@/ui/sideInsets';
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
    <GestureHandlerRootView style={{ flex: 1 }} onStartShouldSetResponderCapture={hideRingOnTouch}>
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
                  <WideFrame>
                    <RootStack signedIn />
                  </WideFrame>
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
            {/* Home's logo replays Launch D over everything, toasts and menus included. */}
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
  // iOS moves a native header's back button to the right, under the iPhone Duo's status column, once the
  // header runs under it. There the app draws the header itself: back button at the top left, background to the edge.
  const statusColumn = hasStatusColumn(useSafeAreaInsets());
  return (
    // Swipe back from anywhere on the screen, not only the left edge.
    <Stack screenOptions={{ fullScreenGestureEnabled: true, headerBackButtonDisplayMode: 'minimal', headerBackVisible, ...(wide ? { animation: 'fade' } : null), ...(statusColumn ? { header: StatusColumnHeader } : null) }} screenLayout={({ children, route }) => <OnScreen routeKey={route.key} name={route.name}>{children}</OnScreen>}>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="connect" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={signedIn}>
        {/* The pane list is home, like the PWA's pane drawer; it draws its own header. */}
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
          name="pane/[paneId]/notify"
          options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
        />
        <Stack.Screen
          name="notify/[notifyId]"
          options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
        />
        <Stack.Screen
          name="pane/[paneId]/new-panel"
          options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
        />
        <Stack.Screen name="session/[sessionId]" options={{ headerShown: false }} />
        {/* An approval as the first tab of its Session's tabs; draws its own bar. */}
        <Stack.Screen name="approval/[notifyId]" options={{ headerShown: false }} />
        {/* Autopilot: its chat, an approval full screen, and a document full screen; each draws its own bar. */}
        <Stack.Screen name="autopilot/index" options={{ headerShown: false }} />
        <Stack.Screen name="autopilot/item/[notifyId]" options={{ headerShown: false }} />
        <Stack.Screen name="autopilot/doc" options={{ headerShown: false }} />
        <Stack.Screen
          name="new"
          options={{ ...sheet, sheetAllowedDetents: [0.8, 1] }}
        />
        <Stack.Screen
          name="sort-approvals"
          options={{ ...sheet, sheetAllowedDetents: 'fitToContents' }}
        />
        {/* A controller's − : the Recent switcher. */}
        <Stack.Screen
          name="recent"
          options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }}
        />
        {/* What another app shared into Pane: pick the Pane or Session it goes to. */}
        <Stack.Screen
          name="share"
          options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }}
        />
        {/* Home's Stale and Done today. */}
        <Stack.Screen name="history" options={{ title: 'History', headerLargeTitle: true, headerBackTitle: 'Home', headerBackButtonDisplayMode: 'default' }} />
        {/* Home's Sessions, Repositories and Archived, from the All panes tile. Rows leave the left edge to swipe-back. */}
        <Stack.Screen name="panes/[section]" options={{ title: '' }} />
        <Stack.Screen name="hosts/new" options={{ title: 'Add a computer', ...grouped }} />
        <Stack.Screen name="hosts/add" options={{ presentation: 'modal', title: 'Add with a code' }} />
        <Stack.Screen name="computers" options={{ title: 'Your computers', ...grouped }} />
      </Stack.Protected>
      <Stack.Screen name="scan" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="pair" options={{ presentation: 'modal', title: 'Connect to host' }} />
      {/* Notification taps and pane links; works signed in or out. */}
      <Stack.Screen name="open" options={{ presentation: 'transparentModal', animation: 'fade', headerShown: false }} />
    </Stack>
  );
}

/** Routes that draw under the display's sides and pad all four edges themselves: the welcome screen and the camera. */
const FULL_BLEED = new Set(['connect', 'scan']);

/**
 * A screen under the one in view (or under a sheet) keeps its controls out of the controller's reach.
 * Screens (not sheets or modals) move with round 2's motion. Every route stays clear of the display's
 * sides (the iPhone Duo's status column): the stack fills the window, so a bar or panel with its own
 * background can run to the edges (`useBleedSides`).
 */
function OnScreen({ routeKey, name, children }: { routeKey: string; name: string; children: ReactNode }) {
  const overlay = isOverlayRoute(name);
  const insets = useSafeAreaInsets();
  const wide = useWideLayout(state => state.wide);
  // Home is docked beside the stack (WideFrame), and keeps clear of the left side itself.
  const docked = use(LandingWidth) !== null;
  const sides = routeSides(insets, { overlay, fullBleed: FULL_BLEED.has(name), wide, docked });
  return (
    <ColumnActive value={useIsFocused()}>
      <SafeAreaSides sides={sides} page={!overlay}>
        {overlay ? children : <ScreenMotion routeKey={routeKey}>{children}</ScreenMotion>}
      </SafeAreaSides>
    </ColumnActive>
  );
}
