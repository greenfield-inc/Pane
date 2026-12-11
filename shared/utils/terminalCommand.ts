import type { TerminalCommand } from '../types/panels';

/** How a `runpane run` tab's command ended, as its tab names it. */
export function commandEndTitle({ outcome, exitCode, signal }: TerminalCommand): string {
  switch (outcome) {
    case 'exited':
      return signal ? `Ended by signal ${signal} (status ${exitCode})` : `Exited with status ${exitCode}`;
    case 'stopped':
      return 'Stopped';
    case 'failed-to-start':
      return 'Did not start';
    default:
      return 'Result unknown';
  }
}

/** Why a command has no exit status of its own; undefined when it has one. */
export function commandEndReason({ outcome, stoppedBy, error }: TerminalCommand): string | undefined {
  switch (outcome) {
    case 'stopped':
      if (stoppedBy === 'pause') return 'Pane stopped it when its tab was paused.';
      if (stoppedBy === 'quit') return 'Pane stopped it when Pane quit.';
      return 'Pane stopped it when its terminal was closed.';
    case 'failed-to-start':
      return error ?? 'Pane stopped before it could start the command.';
    case 'unknown':
      return 'Pane lost it while it was running, so how it ended is unknown.';
    default:
      return undefined;
  }
}
