/**
 * At-a-glance agent status types.
 *
 * The main process detects a raw {@link AgentState} per agent pane from its live
 * terminal screen + OSC title. The renderer maps that to an
 * {@link AgentDisplayStatus} for the sidebar, session list, and pane tabs, where
 * a finished-but-unseen pane reads as `done` and a finished-and-seen pane as
 * `idle`.
 */

/** Raw state derived by the detection engine in the main process. */
export type AgentState = 'blocked' | 'working' | 'idle' | 'unknown';

/** Status rendered in the UI. `done` = idle & not yet seen by the user. */
export type AgentDisplayStatus = 'blocked' | 'working' | 'done' | 'idle' | 'unknown';

/** Snapshot fed to the detection engine for a single pane. */
export interface AgentDetectionInput {
  /** Plain-text of the terminal's visible viewport (bottom of buffer). */
  screen: string;
  /** Current OSC window/icon title, or empty string when unavailable. */
  oscTitle: string;
  /** Current OSC progress payload (e.g. `4;0`), or empty string. */
  oscProgress: string;
}

/** Result of evaluating a manifest against an {@link AgentDetectionInput}. */
export interface AgentDetectionResult {
  state: AgentState;
  /** The matched screen visibly shows live chrome needing human input. */
  visibleBlocker: boolean;
  /** The matched screen visibly shows live working chrome. */
  visibleWorking: boolean;
  /** The matched screen visibly shows live idle chrome. */
  visibleIdle: boolean;
  /**
   * The matched screen is an agent-owned viewer (transcript/history) rather than
   * the live prompt state — callers should hold the previously known state.
   */
  skipStateUpdate: boolean;
  /** Id of the winning rule, or null when the idle fallback was used. */
  matchedRuleId: string | null;
  /**
   * The program reported this state itself (OSC 7501), so it stands as is:
   * output, startup grace and screen rules do not change it.
   */
  reported?: boolean;
}

/** Payload of the `panel:agentStatus` IPC event. */
export interface PanelAgentStatusEvent {
  panelId: string;
  sessionId: string;
  state: AgentState;
  /** Winning rule id or a short reason string, for debugging. */
  reason: string | null;
  /** The CLI agent in the panel; absent for a plain shell. */
  agentType?: string;
  /** On idle: the agent showed its own working signal (spinner, working chrome) since its last idle. */
  workedVisibly?: boolean;
  /**
   * On a chat tab's idle after working: whether the turn that just ended ended with text the person
   * can read, taken at the turn's end (T-117). Terminal tabs leave it out; the host reads their transcript.
   */
  turnEndedWithText?: boolean;
  /** On blocked: the screen lines of the prompt the agent waits on. */
  screenLines?: string[];
  /**
   * On a chat tab's blocked when its agent couldn't start: why. There is nothing to answer, so the
   * sidebar marks the Pane instead of saying it needs you. An older host leaves it out.
   */
  couldNotStart?: string;
}
