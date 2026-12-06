import { AppState, Platform } from 'react-native';

import { secureStore } from '@/auth/secureStore';
import { widgetClock } from '@/features/widgets/widgetRefresh';
import type { WidgetSnapshot } from '@/features/widgets/widgetSnapshot';

import { endLiveBoard, showLiveBoard, takeLiveBoardEnd, type LiveBoardEnd, type LiveBoardShowKind } from '../../../modules/pane-widgets';

import { boardDismissed, boardEndedBySystem, decideBoard, NO_BOARD, parseBoardMemory, type BoardMemory } from './liveBoardRules';
import { liveBoardOn } from './liveBoardSetting';

/** Per phone: what the rules remember between runs (liveBoardRules.ts `BoardMemory`). */
const MEMORY_KEY = 'pane.native.liveBoardMemory';

interface LiveBoardSyncDeps {
  load(): Promise<string | null>;
  save(text: string): Promise<void>;
  /** Pane's switch is on and this build and phone can show a board. */
  enabled(): Promise<boolean>;
  /** The app may put a board up now: always on Android, only while Pane is on screen on iPhone. */
  canStart(): boolean;
  now(): number;
  clock(at: number): string;
  show(json: string, kind: LiveBoardShowKind, alert: boolean): Promise<void>;
  end(lingerMs: number): Promise<void>;
  takeEnd(): Promise<LiveBoardEnd | null>;
}

/**
 * Brings the board on screen in line with a fresh snapshot: reads what the rules remembered and
 * how the board went while the app wasn't looking (swiped away, or ended by the system), lets
 * `decideBoard` choose, hands the native side what to draw and saves the memory for the next run.
 * A native call that fails leaves the memory as it was, so the next run tries again.
 */
export function createLiveBoardSync(deps: LiveBoardSyncDeps): { sync(snapshot: WidgetSnapshot): Promise<void>; stop(): Promise<void> } {
  const sync = async (snapshot: WidgetSnapshot) => {
    let memory = parseBoardMemory(await deps.load());
    const ended = await deps.takeEnd();
    if (ended && memory.since !== null) memory = whenEnded(ended, memory);
    const { step, memory: next } = decideBoard({ snapshot, memory, enabled: await deps.enabled(), canStart: deps.canStart(), now: deps.now(), clock: deps.clock });
    if (step.kind === 'none') {
      if (next !== memory || ended) await deps.save(JSON.stringify(next));
      return;
    }
    if (step.kind === 'end') await deps.end(step.lingerMs);
    else await deps.show(JSON.stringify(step.board), step.kind, step.alert);
    await deps.save(JSON.stringify(next));
  };
  /**
   * Takes the board down at once (the switch turned off). Without a widget or a watch the app then
   * reads no snapshot, so this can't wait for the next refresh.
   */
  const stop = async () => {
    if (parseBoardMemory(await deps.load()).since === null) return;
    await deps.end(0);
    await deps.save(JSON.stringify(NO_BOARD));
  };
  return { sync, stop };
}

function whenEnded(ended: LiveBoardEnd, memory: BoardMemory): BoardMemory {
  return ended === 'dismissed' ? boardDismissed() : boardEndedBySystem(memory);
}

const board = createLiveBoardSync({
  load: () => secureStore.getItem(MEMORY_KEY),
  save: text => secureStore.setItem(MEMORY_KEY, text),
  enabled: liveBoardOn,
  canStart: () => Platform.OS === 'android' || AppState.currentState === 'active',
  now: Date.now,
  clock: widgetClock,
  show: showLiveBoard,
  end: endLiveBoard,
  takeEnd: takeLiveBoardEnd,
});

/**
 * Updates the Live Activity (iPhone) or Live Update (Android) from the snapshot the widgets were
 * just given (widgetSync.ts). Never throws: a board that can't be drawn leaves the widgets as they are.
 */
export async function syncLiveBoard(snapshot: WidgetSnapshot): Promise<void> {
  try {
    await board.sync(snapshot);
  } catch (error) {
    // The module's messages name the cause and carry no Pane or computer names.
    const message = error instanceof Error ? error.message.slice(0, 300) : 'unknown error';
    console.warn(`[liveBoard] The board was not updated: ${message}. It keeps what it showed until the next refresh.`);
  }
}

/** Takes the board down now: Pane's switch for it was turned off. Never throws. */
export async function stopLiveBoard(): Promise<void> {
  try {
    await board.stop();
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : 'unknown error';
    console.warn(`[liveBoard] The board was not taken down: ${message}. The next refresh tries again.`);
  }
}
