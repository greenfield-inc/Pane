import { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { diffTokens, mergeText, splitLines } from '../../../../../shared/utils/mergeText';
import type { KeptVersion } from '../../../../../shared/types/textFile';
import type { OpenTextFile, OpenTextState } from '../../../services/openTextFile';
import { cn } from '../../../utils/cn';

const BAR = 'flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-primary bg-surface-secondary px-4 py-2 text-sm text-text-primary';
const ACTION = 'rounded-md px-2 py-1 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus hover:bg-surface-hover';
/** Stays on one row, under the message when the tab is narrow. */
const ACTIONS = 'ml-auto flex flex-shrink-0 items-center gap-2';
const MAX_SHOWN_LINES = 200;

const WORDS = {
  theirs: { message: 'Another program changed the same words while you were typing. The file has yours.', see: 'See theirs', use: 'Use theirs' },
  mine: { message: 'Another program saved an older copy over your text.', see: 'See mine', use: 'Put mine back' },
} as const;

/** What a text editor says above its text: why that text is not saved, and text another program or the person could lose. */
export function TextFileNotices({ text, state, onHandled }: { text: OpenTextFile; state: OpenTextState; onHandled?: () => void }) {
  const { problem, kept } = state;
  const act = (run: () => Promise<void> | void) => () => { void run(); onHandled?.(); };
  // Always mounted, so a screen reader reads a notice when it appears.
  return (
    <div role="status" className="flex-shrink-0">
      {problem && (
        <div className={BAR}>
          <AlertTriangle className="h-4 w-4 flex-shrink-0 text-status-error" aria-hidden="true" />
          <span className="min-w-0 flex-1 basis-60">
            {problem.missing ? `${problem.message} Its text is still here.` : `Not saved. ${problem.message} Your text is kept here.`}
          </span>
          <div className={ACTIONS}>{problem.missing
            ? <button type="button" className={cn(ACTION, 'border border-border-primary')} onClick={act(() => text.save({ recreate: true }))}>Put the file back</button>
            : <>
                <button type="button" className={cn(ACTION, 'text-text-secondary')} onClick={act(() => text.discard())}>Discard my changes</button>
                <button type="button" className={cn(ACTION, 'border border-border-primary')} onClick={act(() => text.save())}>Try again</button>
              </>}</div>
        </div>
      )}
      {kept && <KeptNotice key={kept.id} kept={kept} current={state.content} onUse={act(() => text.useKept())} onDismiss={act(() => text.dismissKept())} />}
    </div>
  );
}

function KeptNotice({ kept, current, onUse, onDismiss }: { kept: KeptVersion; current: string; onUse(): void; onDismiss(): void }) {
  const [seeing, setSeeing] = useState(false);
  const words = kept.kind === 'mine' ? WORDS.mine : WORDS.theirs;
  return (
    <>
      <div className={BAR}>
        <AlertTriangle className="h-4 w-4 flex-shrink-0 text-status-warning" aria-hidden="true" />
        <span className="min-w-0 flex-1 basis-60">{words.message}</span>
        <div className={ACTIONS}>
          <button type="button" aria-expanded={seeing} className={cn(ACTION, 'text-text-secondary')} onClick={() => setSeeing(value => !value)}>{words.see}</button>
          <button type="button" className={cn(ACTION, 'border border-border-primary')} onClick={onUse}>{words.use}</button>
          <button type="button" aria-label="Dismiss" title="Dismiss" className={cn(ACTION, 'text-text-tertiary')} onClick={onDismiss}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
      </div>
      {seeing && <KeptChanges kept={kept} current={current} />}
    </>
  );
}

/** What using the kept text would change in the file, line by line. */
function KeptChanges({ kept, current }: { kept: KeptVersion; current: string }) {
  const now = splitLines(current);
  const then = splitLines(mergeText(kept.base, current, kept.content, { prefer: 'theirs' }).text);
  const lines = diffTokens(now, then).flatMap(hunk => [
    ...now.slice(hunk.a0, hunk.a1).map((line, index) => ({ key: `now-${hunk.a0 + index}`, added: false, line })),
    ...then.slice(hunk.b0, hunk.b1).map((line, index) => ({ key: `then-${hunk.b0 + index}`, added: true, line })),
  ]);
  return (
    <div role="region" aria-label="The other version" tabIndex={0} className="max-h-60 overflow-auto border-b border-border-primary bg-bg-primary px-4 py-2 font-mono text-xs leading-relaxed">
      {lines.length === 0 && <p className="text-text-secondary">The file already has this text.</p>}
      {lines.slice(0, MAX_SHOWN_LINES).map(({ key, added, line }) => (
        <div key={key} className={cn('whitespace-pre-wrap break-words', added ? 'text-text-primary' : 'text-text-tertiary line-through')}>
          <span className="sr-only">{added ? 'Other version: ' : 'In the file: '}</span>
          <span aria-hidden="true">{added ? '+ ' : '- '}</span>{line.replace(/\n$/u, '') || ' '}
        </div>
      ))}
      {lines.length > MAX_SHOWN_LINES && <p className="text-text-secondary">{`${lines.length - MAX_SHOWN_LINES} more lines`}</p>}
    </div>
  );
}
