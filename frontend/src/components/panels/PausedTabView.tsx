import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Pause, Play, Square, X } from 'lucide-react';
import type { TerminalCommand, TerminalPanelState, TerminalPausedMark, ToolPanel } from '../../../../shared/types/panels';
import { DEFAULT_TERMINAL_FONT_SIZE } from '../../../../shared/types/appearance';
import { Button } from '../ui/Button';
import { useConfigStore } from '../../stores/configStore';
import { pauseOffersResume, pausedLabel, pausedReason, runPauseAction } from '../../utils/pause';
import { runCommandAgain } from '../../utils/runCommandAgain';
import { cn } from '../../utils/cn';
import { formatWhen } from '../../utils/offlineSince';
import { commandEndReason, commandEndTitle } from '../../../../shared/utils/terminalCommand';
import { formatDuration, getTimeDifference } from '../../../../shared/utils/timestampUtils';
import { buildTerminalFontFamily, DEFAULT_TERMINAL_FONT_FAMILY } from '../../utils/terminalTheme';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';

/** Enough lines to fill a tall window; the view opens scrolled to the end. */
const LAST_SCREEN_LINES = 400;
/** Everything a terminal keeps, so a finished command's output scrolls back to its start. */
const COMMAND_OUTPUT_LINES = 10_000;

const scrollbackSchema = boundary.object({
  success: boundary.boolean,
  data: boundary.optional(boundary.object({ content: boundary.string })),
});

/** The slim bar over a tab whose terminal isn't running, with the one action that starts it. */
function StoppedTabBar({ icon, title, detail, hint, action }: {
  icon: ReactNode;
  title: string;
  detail?: string;
  hint?: string;
  action?: { label: string; busyLabel: string; run: () => Promise<void> };
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div
      role="status"
      title={hint}
      className="flex h-[34px] flex-shrink-0 items-center gap-2 border-b border-border-primary bg-surface-secondary pl-3.5 pr-1.5 text-[12.5px] text-text-secondary"
    >
      {icon}
      <span className="min-w-0 truncate">
        <span className="font-semibold text-text-primary">{title}</span>
        {detail && <span className="text-text-tertiary"> · {detail}</span>}
      </span>
      {action && <Button
        type="button"
        size="sm"
        variant="primary"
        className="needs-full-access ml-auto h-6 flex-shrink-0 px-2.5 text-xs"
        loading={busy}
        loadingText={action.busyLabel}
        icon={<Play aria-hidden="true" className="h-3 w-3 fill-current" />}
        onClick={() => {
          setBusy(true);
          void action.run().finally(() => setBusy(false));
        }}
      >
        {action.label}
      </Button>}
    </div>
  );
}

/** What a stopped terminal last showed, read from its saved output. `savedAt` changes with each save. */
function SavedOutput({ panel, savedAt, lines, label, emptyText, dimmed }: {
  panel: ToolPanel;
  savedAt: string;
  lines: number;
  label: string;
  emptyText: string;
  dimmed?: boolean;
}) {
  const panelId = panel.id;
  // SAFETY: only terminal tabs reach here; their custom state is the TerminalPanelState contract.
  const saved = panel.state.customState as TerminalPanelState | undefined;
  // A full-screen agent (Claude, Codex) paints with cursor moves, so its byte log reads as
  // fragments; the emulator's saved screen text is the screen as the person saw it.
  const savedScreen = saved?.isAlternateScreen ? saved.screenText : undefined;
  const [fetched, setFetched] = useState<string | null>(null);
  const screen = savedScreen ?? fetched;
  const scrollRef = useRef<HTMLPreElement>(null);
  const fontFamily = useConfigStore(state => state.config?.terminalFontFamily) || DEFAULT_TERMINAL_FONT_FAMILY;
  const fontSize = useConfigStore(state => state.config?.terminalFontSize) || DEFAULT_TERMINAL_FONT_SIZE;

  useEffect(() => {
    if (savedScreen !== undefined) return;
    let disposed = false;
    void window.electronAPI.invoke('terminal:getScrollbackClean', panelId, lines).then(
      response => {
        if (!disposed) setFetched(decodeOptionalBoundary(response, scrollbackSchema)?.data?.content ?? '');
      },
      () => { if (!disposed) setFetched(''); },
    );
    return () => { disposed = true; };
  }, [panelId, savedAt, savedScreen, lines]);

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [screen]);

  return (
    <pre
      ref={scrollRef}
      tabIndex={0}
      aria-label={label}
      className={cn('m-0 min-h-0 flex-1 overflow-auto whitespace-pre px-4 py-3 leading-[1.55] text-text-primary', dimmed && 'opacity-45')}
      style={{ fontFamily: buildTerminalFontFamily(fontFamily), fontSize }}
    >
      {screen === '' ? <span className="text-text-tertiary">{emptyText}</span> : screen}
    </pre>
  );
}

/**
 * A paused terminal tab: its saved last screen, dimmed, under the paused banner. It never starts
 * the terminal; Resume does, in the tab's saved conversation, and the tab then mounts its live
 * terminal as usual. A tab its Session's move stopped says where the Session is going, with no Resume.
 */
export function PausedTerminalView({ panel, mark }: { panel: ToolPanel; mark: TerminalPausedMark }) {
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-bg-primary" data-testid="paused-terminal-view">
      <StoppedTabBar
        icon={<Pause aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" />}
        title={pausedLabel(mark)}
        detail="last screen"
        hint={pausedReason(mark) ?? undefined}
        action={pauseOffersResume(mark) ? { label: 'Resume', busyLabel: 'Resuming', run: () => runPauseAction({ kind: 'panel', id: panel.id }, false) } : undefined}
      />
      <SavedOutput panel={panel} savedAt={mark.at} lines={LAST_SCREEN_LINES} label="Last screen before the pause" emptyText="No output was saved before the pause." dimmed />
    </div>
  );
}

/**
 * A `runpane run` tab whose command has ended: its output under a bar saying how it ended. Showing
 * it never starts the command; only Run again does.
 */
export function FinishedCommandView({ panel, command, finishedAt }: { panel: ToolPanel; command: TerminalCommand; finishedAt: string }) {
  const succeeded = command.outcome === 'exited' && command.exitCode === 0;
  const Icon = succeeded ? Check : command.outcome === 'stopped' ? Square : X;
  const took = command.startedAt ? formatDuration(getTimeDifference(command.startedAt, finishedAt)) : undefined;
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-bg-primary" data-testid="finished-command-view">
      <StoppedTabBar
        icon={<Icon aria-hidden="true" className={cn('h-3.5 w-3.5 flex-shrink-0', succeeded ? 'text-status-success' : command.outcome === 'stopped' ? 'text-text-tertiary' : 'text-status-error')} />}
        title={commandEndTitle(command)}
        detail={[command.line, took, formatWhen(finishedAt)].filter(Boolean).join(' · ')}
        hint={[commandEndReason(command), command.line].filter(Boolean).join('\n')}
        action={{ label: 'Run again', busyLabel: 'Starting', run: () => runCommandAgain(panel.id) }}
      />
      <SavedOutput panel={panel} savedAt={finishedAt} lines={COMMAND_OUTPUT_LINES} label={`Output of ${command.line}`} emptyText={commandEndReason(command) ?? 'The command printed nothing.'} />
    </div>
  );
}
