import type { QuitBehavior } from '../../../../shared/types/config';

/** What would stop if Pane quit now. */
export interface RunningWork {
  /** Open agents, in a terminal or a chat tab, idle ones included. */
  agents: number;
  /** Run scripts, dev servers and commands still going in a terminal. An empty shell isn't one. */
  programs: number;
}

export type QuitAnswer = 'keep-running' | 'stop' | 'cancel';

interface QuitControllerDeps {
  /** Settings > General > When I quit Pane. */
  behavior: () => QuitBehavior;
  running: () => Promise<RunningWork>;
  /** Asks the person. Resolves 'cancel' once `signal` aborts. */
  ask: (running: RunningWork, signal: AbortSignal) => Promise<QuitAnswer>;
  stayInBackground: () => void;
  /** Starts the real quit, which comes back through `request`. */
  quit: () => void;
}

/**
 * Decides what a quit does: end Pane, or leave it and its agents running in the background.
 * Only a person's quit is decided here. A logout, a shutdown, an update and a kill are approved
 * first, so they never ask, never stay, and close a question that is already open.
 */
export class QuitController {
  private approved = false;
  private deciding: AbortController | null = null;

  constructor(private readonly deps: QuitControllerDeps) {}

  /** The next quit ends Pane without asking. */
  approve(): void {
    this.approved = true;
    this.deciding?.abort();
  }

  /** The approved quit didn't happen, so the next one is decided again. */
  cancel(): void {
    this.approved = false;
  }

  /** Whether this quit ends Pane now. False while Pane decides, or when it stays. */
  request(): boolean {
    if (this.approved) return true;
    if (!this.deciding) void this.decide();
    return false;
  }

  private async decide(): Promise<void> {
    const deciding = new AbortController();
    this.deciding = deciding;
    try {
      const answer = await this.answer(deciding.signal);
      if (deciding.signal.aborted) return;
      if (answer === 'keep-running') this.deps.stayInBackground();
      if (answer === 'stop') {
        this.approved = true;
        this.deps.quit();
      }
    } catch (error) {
      console.error('[Quit] Pane could not decide whether to quit, so it stays open:', error);
    } finally {
      this.deciding = null;
    }
  }

  private async answer(signal: AbortSignal): Promise<QuitAnswer> {
    const behavior = this.deps.behavior();
    if (behavior === 'keep-running') return 'keep-running';
    if (behavior === 'stop-agents') return 'stop';
    const running = await this.deps.running();
    if (signal.aborted) return 'cancel';
    return running.agents + running.programs > 0 ? this.deps.ask(running, signal) : 'stop';
  }
}
