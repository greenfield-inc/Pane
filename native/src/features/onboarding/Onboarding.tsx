import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  interpolate,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';

import { fade } from '@/features/launch/fade';
import { LaunchMark } from '@/features/launch/LaunchMark';
import { useLaunch } from '@/features/launch/launchStore';
import { MARK_SIZE, SETTLED_S } from '@/features/launch/launchTimeline';
import { launchColors, monoFontFamily, useTheme } from '@/theme';
import { Button, Text } from '@/ui';

import { PAGE_SETTLE_MS, PULSE_MS, STAGGER_MS } from './motion';
import { CONNECT_STEPS, INTRO_LINE, nextPage, ONBOARDING_PAGES, pageAtOffset, TAGLINE, type OnboardingPage } from './onboardingFlow';
import { introFit } from './introFit';
import { Enter, OnboardingArt } from './OnboardingArt';

export interface OnboardingProps {
  /** Scan the code: the camera, where pairing starts. */
  onScan(): void;
  /** Paste a code or use Tailscale. */
  onOtherWays(): void;
  onDemo(): void;
  onGetPane(): void;
  /** Leave the onboarding for the connect screen without walking it. */
  onSkip(): void;
}

function TaglineWord({ word, order, after, children }: { word: string; order: number; after: number; children?: ReactNode }) {
  const reduceMotion = useReducedMotion();
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = reduceMotion
      ? withTiming(1, fade(300))
      : withDelay(after + order * STAGGER_MS, withSpring(1, { damping: 14, stiffness: 120 }));
  }, [after, order, reduceMotion, shown]);
  const style = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: (1 - shown.value) * 10 }] }));
  return (
    <Animated.View style={[styles.taglineWordBox, style]}>
      <Text variant="headline" style={styles.taglineWord}>{word}</Text>
      {children}
    </Animated.View>
  );
}

/** A terminal cursor after the tagline, blinking on the onboarding's shared period. */
function Cursor({ delay }: { delay: number }) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const blink = useSharedValue(0);
  useEffect(() => {
    blink.value = reduceMotion ? withTiming(1, fade(300)) : withDelay(delay, withRepeat(withTiming(1, { duration: PULSE_MS / 2 }), -1, true));
  }, [blink, delay, reduceMotion]);
  const style = useAnimatedStyle(() => ({ opacity: blink.value > 0.5 ? 1 : 0 }));
  return <Animated.View style={[styles.cursor, { backgroundColor: theme.colors.accentText }, style]} />;
}

/** When Launch D has settled and the intro's words can arrive, from the launch's start. */
const SETTLED_MS = SETTLED_S * 1000;
/** When the last agent lands as the full stop. */
const DOT_LANDS_MS = SETTLED_MS - 520;
/** From the mark's top to the intro's words. */
const WORDS_TOP = MARK_SIZE + 44;
/** The row Skip sits in, under the status bar. */
const TOP_BAR = 44;
/** The least room between the intro's words and Get started. */
const FOOTER_GAP = 16;

/**
 * The first launch: Launch D plays from the splash screen's own frame (the mark, centered in the
 * window, on the launch's dark background), then Pane's line is typed under it, what Pane on a phone
 * is for, then Get started. The dark background gives way to the theme's as the words arrive.
 */
function Intro({ onStart }: { onStart(): void }) {
  const claimHandoff = useLaunch(state => state.claimHandoff);
  const setIntroDark = useLaunch(state => state.setIntroDark);
  const started = useLaunch(state => state.revealed);
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  // The launch cover leaves at once over this screen: the mark under it is in the same place.
  useEffect(() => claimHandoff(), [claimHandoff]);
  // Light status-bar icons while the background is the launch's dark, in either theme.
  useEffect(() => {
    setIntroDark(true);
    return () => setIntroDark(false);
  }, [setIntroDark]);
  const settled = reduceMotion ? 0 : SETTLED_MS;
  const dark = useSharedValue(1);
  useEffect(() => {
    if (!started) return;
    const fadeMs = reduceMotion ? 200 : 500;
    dark.value = withDelay(settled, withTiming(0, fade(fadeMs)));
    // The icons follow the theme again halfway through the fade.
    const lightened = setTimeout(() => setIntroDark(false), settled + fadeMs / 2);
    const landed = reduceMotion ? null : setTimeout(() => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => undefined), DOT_LANDS_MS);
    return () => {
      clearTimeout(lightened);
      if (landed) clearTimeout(landed);
    };
  }, [started, settled, reduceMotion, dark, setIntroDark]);
  const darkStyle = useAnimatedStyle(() => ({ opacity: dark.value }));

  // The mark stays where the splash drew it while it plays. When the words arrive and would reach
  // Get started (a short window, large text, landscape), the mark and words move up together, and
  // shrink only if that is not enough.
  const [height, setHeight] = useState(0);
  const [wordsHeight, setWordsHeight] = useState(0);
  const [footerHeight, setFooterHeight] = useState(0);
  const fit = introFit({
    height,
    top: insets.top + TOP_BAR,
    bottom: height - insets.bottom - footerHeight - FOOTER_GAP,
    mark: MARK_SIZE,
    wordsTop: WORDS_TOP,
    words: wordsHeight,
  });
  const shift = useSharedValue(0);
  const scale = useSharedValue(1);
  const startedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!started) return;
    startedAt.current ??= Date.now();
    // With the words when they arrive; at once after that (a rotation).
    const wait = Math.max(0, settled - (Date.now() - startedAt.current));
    const move = { duration: reduceMotion ? 0 : 450, easing: Easing.out(Easing.cubic) };
    shift.value = withDelay(wait, withTiming(fit.shift, move));
    scale.value = withDelay(wait, withTiming(fit.scale, move));
  }, [started, settled, reduceMotion, fit.shift, fit.scale, shift, scale]);
  const fitStyle = useAnimatedStyle(() => ({ transform: [{ translateY: shift.value }, { scale: scale.value }] }));

  return (
    <Animated.View
      style={StyleSheet.absoluteFill}
      pointerEvents="box-none"
      exiting={FadeOut.duration(220)}
      onLayout={event => setHeight(event.nativeEvent.layout.height)}
    >
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: launchColors.background }, darkStyle]} pointerEvents="none" />
      <View style={styles.introCenter} pointerEvents="box-none">
        <Animated.View style={[styles.introMark, fitStyle]} pointerEvents="box-none">
          <LaunchMark started={started} />
          {started ? <IntroWords after={settled} onHeight={setWordsHeight} /> : null}
        </Animated.View>
      </View>
      {started ? <IntroFooter after={settled} onStart={onStart} onHeight={setFooterHeight} /> : null}
    </Animated.View>
  );
}

function IntroWords({ after, onHeight }: { after: number; onHeight(height: number): void }) {
  const words = TAGLINE.split(' ');
  const typed = after + words.length * STAGGER_MS;
  return (
    <View style={styles.introText} onLayout={event => onHeight(event.nativeEvent.layout.height)}>
      <View accessible accessibilityRole="text" accessibilityLabel={TAGLINE} style={styles.tagline}>
        {/* The cursor rides the last word, so it never wraps onto a line of its own. */}
        {words.map((word, index) => (
          <TaglineWord key={`${word}-${index}`} word={word} order={index} after={after}>
            {index === words.length - 1 ? <Cursor delay={typed} /> : null}
          </TaglineWord>
        ))}
      </View>
      <Animated.View entering={FadeIn.delay(typed + 150).duration(500)}>
        <Text variant="body" tone="secondary" style={styles.centered}>{INTRO_LINE}</Text>
      </Animated.View>
    </View>
  );
}

function IntroFooter({ after, onStart, onHeight }: { after: number; onStart(): void; onHeight(height: number): void }) {
  const insets = useSafeAreaInsets();
  const delay = after + TAGLINE.split(' ').length * STAGGER_MS + 500;
  return (
    <View style={[styles.introFooter, { bottom: insets.bottom }]} pointerEvents="box-none" onLayout={event => onHeight(event.nativeEvent.layout.height)}>
      <Animated.View entering={FadeIn.delay(delay).duration(400)} style={styles.footer}>
        <Button testID="onboarding-start" title="Get started" onPress={onStart} />
      </Animated.View>
    </View>
  );
}

const ART_HEIGHT = 340;

function Page({ page, index, width, scrollX, active }: { page: OnboardingPage; index: number; width: number; scrollX: SharedValue<number>; active: boolean }) {
  // The art drifts slower than the page and the text a little faster, so a swipe has depth.
  const art = useAnimatedStyle(() => {
    const offset = (scrollX.value - index * width) / width;
    return { opacity: interpolate(offset, [-1, 0, 1], [0, 1, 0]), transform: [{ translateX: offset * width * 0.35 }, { scale: interpolate(offset, [-1, 0, 1], [0.85, 1, 0.85]) }] };
  });
  const copy = useAnimatedStyle(() => {
    const offset = (scrollX.value - index * width) / width;
    return { opacity: interpolate(offset, [-0.6, 0, 0.6], [0, 1, 0]), transform: [{ translateX: offset * -width * 0.12 }] };
  });
  // On a short screen (a phone turned sideways) the art shrinks and the page scrolls, so the title stays reachable.
  const { height } = useWindowDimensions();
  const artHeight = Math.min(ART_HEIGHT, Math.round(height * 0.42));
  return (
    <ScrollView style={{ width }} contentContainerStyle={styles.page} showsVerticalScrollIndicator={false} testID={`onboarding-page-${index}`}>
      <Animated.View style={[styles.art, { height: artHeight }, art]}>
        <OnboardingArt kind={page.art} active={active} />
      </Animated.View>
      <Animated.View style={[styles.copy, copy]}>
        <Text variant="largeTitle" style={styles.centered} accessibilityRole="header">{page.title}</Text>
        <Text variant="body" tone="secondary" style={styles.centered}>{page.body}</Text>
        {page.art === 'connect' && (
          <View style={styles.steps}>
            {CONNECT_STEPS.map((step, order) => (
              <Enter key={step} active={active} order={order + 2} from={10}>
                <StepRow number={order + 1} label={step} />
              </Enter>
            ))}
          </View>
        )}
      </Animated.View>
    </ScrollView>
  );
}

function StepRow({ number, label }: { number: number; label: string }) {
  const theme = useTheme();
  return (
    <View style={styles.step}>
      <View style={[styles.stepNumber, { backgroundColor: theme.colors.selected }]}>
        <Text variant="caption" tone="accent">{number}</Text>
      </View>
      <Text variant="subhead" style={styles.stepLabel}>{label}</Text>
    </View>
  );
}

function Dot({ index, width, scrollX }: { index: number; width: number; scrollX: SharedValue<number> }) {
  const theme = useTheme();
  const style = useAnimatedStyle(() => {
    const near = Math.max(0, 1 - Math.abs(scrollX.value / Math.max(width, 1) - index));
    return { width: 8 + near * 16, opacity: 0.35 + near * 0.65 };
  });
  return <Animated.View style={[styles.dot, { backgroundColor: theme.colors.accentText }, style]} />;
}

/** Three pages, swiped or stepped with Continue; the last one hands over to pairing. */
function Walkthrough({ onScan, onOtherWays, onDemo, onGetPane }: Omit<OnboardingProps, 'onSkip'>) {
  const { width } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scrollX = useSharedValue(0);
  const [page, setPage] = useState(0);
  const last = nextPage(page) === null;
  const onScroll = useAnimatedScrollHandler(event => { scrollX.value = event.contentOffset.x; });
  // The last page's buttons appear where Continue was: a quick second tap on Continue would land
  // on one of them, so they ignore taps until the page change has settled.
  const armedAt = useRef(0);
  const armed = (action: () => void) => () => {
    if (Date.now() >= armedAt.current) action();
  };

  // A rotation changes the page width: keep the same page in view instead of stopping between two.
  const pageRef = useRef(page);
  pageRef.current = page;
  useEffect(() => {
    const x = pageRef.current * width;
    scrollRef.current?.scrollTo({ x, animated: false });
    scrollX.value = x;
  }, [width, scrollRef, scrollX]);

  const goTo = (index: number) => {
    armedAt.current = Date.now() + PAGE_SETTLE_MS;
    scrollRef.current?.scrollTo({ x: index * width, animated: !reduceMotion });
    setPage(index);
  };

  return (
    <Animated.View style={styles.flex} entering={FadeIn.duration(380)}>
      <Animated.ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        onMomentumScrollEnd={event => setPage(pageAtOffset(event.nativeEvent.contentOffset.x, width))}
        style={styles.flex}
        testID="onboarding-pages"
      >
        {ONBOARDING_PAGES.map((item, index) => (
          <Page key={item.art} page={item} index={index} width={width} scrollX={scrollX} active={index === page} />
        ))}
      </Animated.ScrollView>
      <View style={styles.dots} accessibilityLabel={`Page ${page + 1} of ${ONBOARDING_PAGES.length}`}>
        {ONBOARDING_PAGES.map((item, index) => <Dot key={item.art} index={index} width={width} scrollX={scrollX} />)}
      </View>
      <View style={styles.footer}>
        {last ? (
          <Animated.View key="last" entering={FadeIn.duration(300)} style={styles.actions}>
            <Button testID="onboarding-scan" title="Scan the code" onPress={armed(onScan)} />
            <Button testID="onboarding-demo" title="Try a demo first" variant="secondary" onPress={armed(onDemo)} />
            <View style={styles.links}>
              <Button testID="onboarding-get-pane" title="I don't have Pane yet" variant="plain" onPress={armed(onGetPane)} />
              <Button testID="onboarding-other-ways" title="Other ways to connect" variant="plain" onPress={armed(onOtherWays)} />
            </View>
          </Animated.View>
        ) : (
          <Animated.View key="next" entering={FadeIn.duration(200)}>
            <Button testID="onboarding-continue" title="Continue" onPress={() => goTo(nextPage(page) ?? page)} />
          </Animated.View>
        )}
      </View>
    </Animated.View>
  );
}

/**
 * First launch on a phone with no computer: the logo and Pane's line, then what Pane on a phone
 * does, then how to pair. Shown once; Skip and every way out land on the connect screen.
 */
export function Onboarding(props: OnboardingProps) {
  const theme = useTheme();
  const [step, setStep] = useState<'intro' | 'pages'>('intro');
  const reduceMotion = useReducedMotion();
  const skipped = useRef(false);
  const { width, height } = useWindowDimensions();
  const skipAfter = step === 'intro' && !reduceMotion ? SETTLED_MS : 300;
  return (
    <View style={[styles.flex, { backgroundColor: theme.colors.background }]} testID="onboarding">
      {/* A soft accent glow behind everything, strongest around the logo and the art. Redrawn at the new size after a rotation. */}
      <Svg key={`${width}x${height}`} style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <RadialGradient id="onboarding-glow" cx="50%" cy="34%" rx="75%" ry="45%">
            <Stop offset="0" stopColor={theme.colors.accent} stopOpacity={theme.scheme === 'dark' ? 0.22 : 0.1} />
            <Stop offset="1" stopColor={theme.colors.accent} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#onboarding-glow)" />
      </Svg>
      {/* The intro is laid out on the whole window, so its mark sits exactly where the splash drew it. */}
      {step === 'intro' ? <Intro onStart={() => setStep('pages')} /> : null}
      <SafeAreaView style={styles.flex} pointerEvents="box-none">
        <View style={styles.top}>
          <Animated.View key={step} entering={FadeIn.delay(skipAfter).duration(300)}>
            <Pressable
              testID="onboarding-skip"
              accessibilityRole="button"
              accessibilityLabel="Skip"
              hitSlop={12}
              onPress={() => {
                if (skipped.current) return;
                skipped.current = true;
                props.onSkip();
              }}
            >
              <Text variant="callout" tone="muted">Skip</Text>
            </Pressable>
          </Animated.View>
        </View>
        {step === 'pages' ? <Walkthrough {...props} /> : null}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  top: { height: 44, paddingHorizontal: 20, alignItems: 'flex-end', justifyContent: 'center' },
  introCenter: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  introMark: { width: MARK_SIZE, height: MARK_SIZE, alignItems: 'center' },
  // Under the mark, as in the approved launch: the line's center about 58 dp below the tile.
  introText: { position: 'absolute', top: WORDS_TOP, width: 320, alignItems: 'center', gap: 12 },
  introFooter: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  tagline: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', columnGap: 8 },
  taglineWordBox: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  taglineWord: { fontFamily: monoFontFamily, fontSize: 16 },
  cursor: { width: 9, height: 18, borderRadius: 1 },
  page: { flexGrow: 1, paddingHorizontal: 24, paddingTop: 8, paddingBottom: 8, gap: 28 },
  // One height for every page's art (ART_HEIGHT, less on a short screen), so titles sit on the same line as you swipe.
  art: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  copy: { gap: 10, alignItems: 'center', alignSelf: 'center', maxWidth: 380 },
  centered: { textAlign: 'center' },
  steps: { alignSelf: 'stretch', gap: 10, marginTop: 10 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepNumber: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  stepLabel: { flex: 1 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 6, paddingVertical: 14 },
  dot: { height: 8, borderRadius: 4 },
  footer: { paddingHorizontal: 24, paddingBottom: 16, width: '100%', maxWidth: 480, alignSelf: 'center' },
  actions: { gap: 10 },
  links: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap' },
});
