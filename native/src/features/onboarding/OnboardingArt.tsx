import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeInUp,
  FadeOut,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
  ZoomIn,
} from 'react-native-reanimated';

import { StatusTiles } from '@/features/home/StatusTiles';
import { monoFontFamily, useTheme, withAlpha } from '@/theme';
import { Text } from '@/ui';

import { PULSE_MS, STAGGER_MS } from './motion';
import type { OnboardingArt as ArtKind } from './onboardingFlow';

/** Rises into place `order` steps after its page becomes the one on screen, and resets when it leaves. */
export function Enter({ active, order = 0, from = 16, style, children }: { active: boolean; order?: number; from?: number; style?: ViewStyle; children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  const shown = useSharedValue(0);
  useEffect(() => {
    if (!active) shown.value = 0;
    else if (reduceMotion) shown.value = withTiming(1, { duration: 200 });
    else shown.value = withDelay(order * STAGGER_MS, withSpring(1, { damping: 15, stiffness: 140 }));
  }, [active, order, reduceMotion, shown]);
  const animated = useAnimatedStyle(() => ({
    opacity: Math.min(1, shown.value * 1.4),
    transform: [{ translateY: (1 - shown.value) * from }, { scale: 0.96 + shown.value * 0.04 }],
  }));
  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

/**
 * The beat a page's little story is on: counts up one per PULSE_MS while its page is on screen,
 * wrapping at `beats`, and starts over when the page comes back. Under Reduce Motion it holds on
 * `still`, the story's resolved end.
 */
function useStory(active: boolean, beats: number, still: number): number {
  const reduceMotion = useReducedMotion();
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    setBeat(0);
    if (!active || reduceMotion) return;
    const timer = setInterval(() => setBeat(current => (current + 1) % beats), PULSE_MS);
    return () => clearInterval(timer);
  }, [active, beats, reduceMotion]);
  return reduceMotion ? still : beat;
}

/** A looping 0 to 1 to 0 on the onboarding's shared period; still under Reduce Motion. */
function useLoop(active: boolean, still = 1) {
  const reduceMotion = useReducedMotion();
  const value = useSharedValue(still);
  useEffect(() => {
    if (!active || reduceMotion) {
      cancelAnimation(value);
      value.value = still;
      return;
    }
    value.value = 0;
    value.value = withRepeat(withTiming(1, { duration: PULSE_MS / 2, easing: Easing.inOut(Easing.ease) }), -1, true);
    return () => cancelAnimation(value);
  }, [active, reduceMotion, still, value]);
  return value;
}

type Status = 'working' | 'needs' | 'ready';

function useStatusColor(status: Status): string {
  const theme = useTheme();
  return { working: theme.colors.accent, needs: theme.colors.warning, ready: theme.colors.success }[status];
}

const STATUS_LABEL: Record<Status, string> = { working: 'Working', needs: 'Needs you', ready: 'Ready' };

function StatusDot({ status, pulsing }: { status: Status; pulsing: boolean }) {
  const color = useStatusColor(status);
  const pulse = useLoop(pulsing, 0);
  const ring = useAnimatedStyle(() => ({ opacity: pulsing ? 0.6 * (1 - pulse.value) : 0, transform: [{ scale: 1 + pulse.value * 1.4 }] }));
  return (
    <View style={styles.dotBox}>
      <Animated.View style={[styles.dot, { backgroundColor: color }, ring]} />
      <View style={[styles.dot, { backgroundColor: color }]} />
    </View>
  );
}

/** A Pane's row as Home lists it: status dot, name, agent, and its status on the right. */
function PaneRow({ name, agent, status, last }: { name: string; agent: string; status: Status; last?: boolean }) {
  const theme = useTheme();
  const color = useStatusColor(status);
  return (
    <View style={[styles.row, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border }]}>
      <StatusDot status={status} pulsing={status === 'working'} />
      <View style={styles.rowText}>
        <Text variant="callout" numberOfLines={1}>{name}</Text>
        <Text variant="rowDetail" tone="muted" numberOfLines={1}>{agent}</Text>
      </View>
      {/* Keyed on the status, so a change pops in instead of swapping silently. */}
      <Animated.View key={status} entering={ZoomIn.springify().damping(12)} style={[styles.pill, { backgroundColor: withAlpha(color, 0.16), borderRadius: theme.radius.pill }]}>
        <Text variant="caption" style={{ color }}>{STATUS_LABEL[status]}</Text>
      </Animated.View>
    </View>
  );
}

function ListCard({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return <View style={[styles.listCard, { backgroundColor: theme.colors.surfaceRaised, borderRadius: theme.radius.card }]}>{children}</View>;
}

/** Home as it will look: its four tiles and the Panes under them, while an agent finishes. */
function AgentsArt({ active }: { active: boolean }) {
  // Beats 0-1: fix-login works. Beats 2-3: it finished, so Working counts one fewer and All panes lists it.
  const finished = useStory(active, 4, 2) >= 2;
  return (
    <View style={styles.stack} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Enter active={active} order={0}>
        <View pointerEvents="none" style={styles.tiles}>
          <StatusTiles
            counts={{ all: 3, needs: 1, working: finished ? 1 : 2, pinned: 1 }}
            selected={finished ? 'all' : 'working'}
            onSelect={() => undefined}
          />
        </View>
      </Enter>
      <Enter active={active} order={2}>
        <ListCard>
          <PaneRow name="fix-login-redirect" agent="Claude Code" status={finished ? 'ready' : 'working'} />
          <PaneRow name="add-billing-tests" agent="Codex" status="needs" />
          <PaneRow name="update-docs" agent="Cursor" status="working" last />
        </ListCard>
      </Enter>
    </View>
  );
}

/** An agent asks; the phone shows it; Allow; the agent keeps going. */
function ApprovalsArt({ active }: { active: boolean }) {
  const theme = useTheme();
  // Beats: 0 the question arrives, 1 Allow is pressed, 2-3 allowed and working again.
  const beat = useStory(active, 4, 2);
  const pressed = useSharedValue(0);
  useEffect(() => {
    pressed.value = beat === 1 ? withSpring(1, { damping: 10, stiffness: 200 }) : withTiming(0, { duration: 150 });
  }, [beat, pressed]);
  const allow = useAnimatedStyle(() => ({ transform: [{ scale: 1 - pressed.value * 0.06 }], opacity: 1 - pressed.value * 0.15 }));
  const answered = beat >= 2;
  return (
    <View style={styles.stack} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {!answered ? (
        <Animated.View key="ask" entering={FadeInUp.springify().damping(14)} exiting={FadeOut.duration(180)} style={styles.stack}>
          <View style={[styles.banner, { backgroundColor: theme.colors.surfaceRaised, borderRadius: theme.radius.card }]}>
            <View style={[styles.bannerIcon, { backgroundColor: withAlpha(theme.colors.warning, 0.18), borderRadius: theme.radius.md }]}>
              <Text variant="headline" style={{ color: theme.colors.warning }}>!</Text>
            </View>
            <View style={styles.rowText}>
              <Text variant="caption" tone="muted">PANE · NOW</Text>
              <Text variant="callout" numberOfLines={1}>Codex needs you in add-billing-tests</Text>
            </View>
          </View>
          <View style={[styles.question, { backgroundColor: theme.colors.surfaceRaised, borderRadius: theme.radius.card, borderColor: withAlpha(theme.colors.warning, 0.5) }]}>
            <Text variant="headline">Run the test suite?</Text>
            <View style={[styles.command, { backgroundColor: theme.colors.background, borderRadius: theme.radius.md }]}>
              <Text variant="footnote" tone="secondary" style={{ fontFamily: monoFontFamily }}>$ pnpm test --filter billing</Text>
            </View>
            <View style={styles.choices}>
              <View style={[styles.choice, { borderColor: theme.colors.border, borderRadius: theme.radius.md }]}>
                <Text variant="callout" tone="secondary">Deny</Text>
              </View>
              <Animated.View style={[styles.choice, { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent, borderRadius: theme.radius.md }, allow]}>
                <Text variant="callout" tone="onAccent">Allow</Text>
              </Animated.View>
            </View>
          </View>
        </Animated.View>
      ) : (
        <Animated.View key="done" entering={FadeIn.duration(240)} exiting={FadeOut.duration(180)} style={styles.stack}>
          <Animated.View entering={ZoomIn.springify().damping(18)} style={[styles.approved, { backgroundColor: withAlpha(theme.colors.success, 0.14), borderRadius: theme.radius.card }]}>
            <View style={[styles.check, { backgroundColor: theme.colors.success }]}>
              <Text variant="callout" tone="onAccent">✓</Text>
            </View>
            <View style={styles.rowText}>
              <Text variant="headline">Allowed</Text>
              <Text variant="rowDetail" tone="secondary">Codex keeps going</Text>
            </View>
          </Animated.View>
          <ListCard>
            <PaneRow name="add-billing-tests" agent="Codex · running tests" status="working" last />
          </ListCard>
        </Animated.View>
      )}
    </View>
  );
}

/** Pane's QR on the computer, framed by the phone's camera, with the scan line sweeping it. */
function ConnectArt({ active }: { active: boolean }) {
  const theme = useTheme();
  const scan = useLoop(active, 0.5);
  const line = useAnimatedStyle(() => ({ top: `${10 + scan.value * 80}%` }));
  const corner = (position: ViewStyle) => <View style={[styles.corner, position, { borderColor: theme.colors.accentText }]} />;
  return (
    <Enter active={active} order={0} style={styles.center}>
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[styles.frame, { backgroundColor: theme.colors.surfaceRaised, borderRadius: theme.radius.hero }]}>
        <View style={[styles.qrCard, { backgroundColor: theme.colors.text, borderRadius: theme.radius.lg }]}>
          <View style={styles.qr}>
            {QR.map((on, index) => <View key={index} style={[styles.qrCell, { backgroundColor: on ? theme.colors.background : 'transparent' }]} />)}
          </View>
        </View>
        {corner({ top: 12, left: 12, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 12 })}
        {corner({ top: 12, right: 12, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 12 })}
        {corner({ bottom: 12, left: 12, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 12 })}
        {corner({ bottom: 12, right: 12, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 12 })}
        <Animated.View style={[styles.scanLine, { backgroundColor: theme.colors.accentText }, line]} />
      </View>
    </Enter>
  );
}

// A 7×7 code-like pattern: three finder corners and a scatter of modules.
const QR = [
  1, 1, 1, 0, 1, 1, 1,
  1, 0, 1, 1, 1, 0, 1,
  1, 1, 1, 0, 1, 1, 1,
  0, 1, 0, 1, 0, 1, 0,
  1, 1, 1, 0, 1, 0, 1,
  1, 0, 1, 1, 0, 1, 1,
  1, 1, 1, 0, 1, 1, 0,
].map(Boolean);

export function OnboardingArt({ kind, active }: { kind: ArtKind; active: boolean }) {
  if (kind === 'agents') return <AgentsArt active={active} />;
  if (kind === 'approvals') return <ApprovalsArt active={active} />;
  return <ConnectArt active={active} />;
}

const styles = StyleSheet.create({
  stack: { width: '100%', maxWidth: 360, gap: 10 },
  center: { alignItems: 'center' },
  tiles: { marginHorizontal: -12 },
  listCard: { overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 11 },
  rowText: { flex: 1, minWidth: 0 },
  pill: { paddingHorizontal: 9, paddingVertical: 3 },
  dotBox: { width: 10, height: 10, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', width: 10, height: 10, borderRadius: 5 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 },
  bannerIcon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  question: { padding: 16, gap: 12, borderWidth: 1 },
  command: { paddingHorizontal: 10, paddingVertical: 8 },
  choices: { flexDirection: 'row', gap: 10 },
  choice: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  approved: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  check: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  frame: { width: 220, height: 220, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  qrCard: { padding: 12 },
  qr: { width: 112, height: 112, flexDirection: 'row', flexWrap: 'wrap' },
  qrCell: { width: 16, height: 16, borderRadius: 3 },
  corner: { position: 'absolute', width: 36, height: 36 },
  scanLine: { position: 'absolute', left: 20, right: 20, height: 2, borderRadius: 1, opacity: 0.9 },
});
