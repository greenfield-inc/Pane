/**
 * Whether the launch animation is on screen. It lives apart from launchIntro.ts, which imports the
 * animation's worker through a Vite-only `?worker` URL, so ThemeProvider (and every test fixture
 * esbuild bundles around it) can ask without loading the animation.
 */
let onScreen = false;

/** The launch is on screen (the title bar's plate is the launch's until it leaves). */
export function isLaunchIntroPlaying(): boolean {
  return onScreen;
}

export function setLaunchIntroPlaying(value: boolean): void {
  onScreen = value;
}
