import { app } from 'electron';

let approve: () => void = () => {};

/** Told before a quit that must not ask: main's QuitController approves it. */
export function onQuitWithoutAsking(listener: () => void): void {
  approve = listener;
}

/** Ends Pane and its agents now: updates, and "Quit and stop agents". */
export function quitWithoutAsking(): void {
  approve();
  app.quit();
}
