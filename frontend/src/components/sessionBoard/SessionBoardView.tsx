import { useMemo, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { NotifyItem } from '../../../../shared/types/notify';
import { SESSION_BOARD_STEPS, type OrchestrationSessionOverview } from '../../../../shared/types/orchestrationSession';
import { BOARD_STEP_LABEL, BOARD_WAITS_LABEL, boardDoneDetail, boardDuration, boardRowNote, boardTime, sessionBoard, type BoardDone, type BoardRow, type BoardWaitsOn, type SessionBoard } from '../../../../shared/sessionBoard';
import { cn } from '../../utils/cn';
import { useNow } from '../notify/useNow';
import { openPaneTarget } from '../terminal/openPaneLink';
import { Button } from '../ui/Button';
import './sessionBoard.css';

const HEADING = 'mb-2 text-xs font-semibold text-text-tertiary';
const CARD = 'rounded-[10px] border border-border-primary bg-surface-secondary px-3.5';
const CARD_ROW = 'flex items-center gap-2.5 border-t border-border-primary py-2.5 first:border-t-0';
const TIME = 'shrink-0 whitespace-nowrap text-xs tabular-nums text-text-secondary';

export interface SessionBoardActions {
  openApproval: (approvalId: string) => void;
  /** Opens a page, pull request or Pane an agent linked. */
  openLink: (url: string) => void;
}

/**
 * The live board in a Session's Overview: what waits on the person, what is stuck, how far along each
 * piece of work is, and what changed since they last looked. Its rules are `sessionBoard`'s, which
 * the phone draws too. `children` is the last fold, the Session's own record.
 */
export function SessionBoardView({ overview, approvals, recordedDecisions, actions, children }: {
  overview: OrchestrationSessionOverview;
  approvals: readonly NotifyItem[];
  /** Decisions kept on the Session itself, after the status file's. */
  recordedDecisions: readonly string[];
  actions: SessionBoardActions;
  children?: ReactNode;
}) {
  const now = useNow();
  const board = useMemo(() => sessionBoard(overview, approvals), [overview, approvals]);
  return (
    <div className="session-board space-y-5 text-[13px]" data-testid="session-board">
      {board.waiting.length > 0 && (
        <section aria-label="Waiting on you">
          <h3 className={HEADING}>Waiting on you</h3>
          <ul className={cn(CARD, 'border-status-warning/50 bg-status-warning/10')}>
            {board.waiting.map(item => (
              <AttentionRow key={item.approvalId} waitsOn="you" name={item.name} detail={item.question} time={`waited ${boardDuration(item.since, now)}`}>
                <Button type="button" size="sm" aria-label={`Open: ${item.question}`} onClick={() => actions.openApproval(item.approvalId)}>Open</Button>
              </AttentionRow>
            ))}
          </ul>
        </section>
      )}
      {board.stuck.length > 0 && (
        <section aria-label="Stuck">
          <h3 className={HEADING}>Stuck</h3>
          <ul className={cn(CARD, 'border-status-error/50')}>
            {board.stuck.map(row => (
              <AttentionRow key={row.key} waitsOn="stuck" name={row.name} detail={row.reason} time={row.since === undefined ? undefined : `stopped ${boardDuration(row.since, now)} ago`}>
                {row.opens && <Button type="button" size="sm" variant="secondary" aria-label={`Look at ${row.name}`} onClick={() => row.opens && void openPaneTarget(row.opens)}>Look</Button>}
              </AttentionRow>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Work">
        <h3 className={HEADING}>Work</h3>
        {board.work.length === 0
          ? <p className="text-text-muted">{board.done.length > 0 ? 'Nothing in progress.' : 'No work yet. Each Pane that joins this Session shows up here.'}</p>
          : <WorkTable work={board.work} now={now} />}
      </section>
      {board.since && (
        <section aria-label="Since you last looked">
          <h3 className={HEADING}>Since you last looked at {boardTime(board.since.at, now)}</h3>
          <ul className={cn(CARD, 'py-2')}>
            {board.since.news.length === 0 && <li className="py-1 text-text-muted">Nothing new.</li>}
            {board.since.news.map(news => (
              <li key={news.key} className="flex gap-3 py-1">
                <span className="shrink-0 tabular-nums text-text-tertiary">{boardTime(news.at, now)}</span>
                <span className="min-w-0 select-text break-words text-text-primary">{news.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <BoardFolds board={board} recordedDecisions={recordedDecisions} now={now} openLink={actions.openLink}>{children}</BoardFolds>
    </div>
  );
}

function AttentionRow({ waitsOn, name, detail, time, children }: { waitsOn: BoardWaitsOn; name: string; detail?: string; time?: string; children?: ReactNode }) {
  return (
    <li className={`session-board-attention ${CARD_ROW}`}>
      <i className="session-board-dot shrink-0" data-waits={waitsOn} aria-hidden="true" />
      <div className="min-w-0 flex-1 select-text">
        <p className="truncate font-semibold text-text-primary" title={name}>{name}</p>
        <p className="line-clamp-3 break-words text-xs text-text-secondary" title={detail}>{detail}</p>
      </div>
      <div className="session-board-attention-end flex shrink-0 items-center gap-x-2.5 gap-y-1">
        {time && <span className={TIME}>{time}</span>}
        {children}
      </div>
    </li>
  );
}

const LEGEND = ['agent', 'you', 'stuck', 'github'] as const;

function WorkTable({ work, now }: { work: readonly BoardRow[]; now: number }) {
  const legend: readonly BoardWaitsOn[] = work.some(row => row.waitsOn === 'idle') ? [...LEGEND, 'idle'] : LEGEND;
  return (
    <>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-text-secondary" aria-label="Colors">
        <li className="flex items-center gap-1.5"><i className="session-board-dot" data-waits="done" aria-hidden="true" />Done</li>
        {legend.map(waits => <li key={waits} className="flex items-center gap-1.5"><i className="session-board-dot" data-waits={waits} aria-hidden="true" />{BOARD_WAITS_LABEL[waits]}</li>)}
      </ul>
      <table className="session-board-work">
        <colgroup><col className="name" />{SESSION_BOARD_STEPS.map(step => <col key={step} />)}<col className="since" /></colgroup>
        <thead>
          <tr className="text-xs text-text-tertiary">
            <th scope="col" className="pb-1.5 text-left font-normal">{work.length} in progress</th>
            {SESSION_BOARD_STEPS.map(step => <th key={step} scope="col" className="step pb-1.5 font-normal">{BOARD_STEP_LABEL[step]}</th>)}
            <th scope="col" className="pb-1.5 text-right font-normal">In this state</th>
          </tr>
        </thead>
        <tbody>
          {work.map(row => <WorkRow key={row.key} row={row} now={now} />)}
        </tbody>
      </table>
    </>
  );
}

function WorkRow({ row, now }: { row: BoardRow; now: number }) {
  const at = SESSION_BOARD_STEPS.indexOf(row.step);
  const { opens } = row;
  return (
    <tr data-testid="session-board-row">
      <td className="pr-2">
        {opens
          ? <button type="button" title={`Open ${row.name}`} onClick={() => void openPaneTarget(opens)} className="block max-w-full truncate rounded text-left font-semibold text-text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">{row.name}</button>
          : <span className="block truncate font-semibold text-text-primary" title={row.name}>{row.name}</span>}
        <span className="block truncate text-xs text-text-tertiary" title={boardRowNote(row)}><span className="session-board-step-name">{BOARD_STEP_LABEL[row.step]} · </span>{boardRowNote(row)}</span>
      </td>
      {SESSION_BOARD_STEPS.map((step, index) => (
        <td key={step} className="session-board-step" data-at={index < at ? 'done' : index === at ? 'now' : 'ahead'}
          data-end={index === 0 ? 'first' : index === SESSION_BOARD_STEPS.length - 1 ? 'last' : undefined}>
          <i className="session-board-dot" data-waits={index === at ? row.waitsOn : undefined} aria-hidden="true" />
          {index === at && <span className="sr-only">{BOARD_WAITS_LABEL[row.waitsOn]}</span>}
        </td>
      ))}
      <td className="whitespace-nowrap text-right tabular-nums text-text-secondary">{row.since === undefined ? '' : boardDuration(row.since, now)}</td>
    </tr>
  );
}

function BoardFolds({ board, recordedDecisions, now, openLink, children }: { board: SessionBoard; recordedDecisions: readonly string[]; now: number; openLink: (url: string) => void; children?: ReactNode }) {
  const decisions = board.decisions.length + recordedDecisions.length;
  const newest = board.done[0];
  return (
    <div className="border-b border-border-primary">
      {newest && (
        <BoardFold title="Done" hint={board.done.length === 1 ? doneLine(newest, now) : `${board.done.length} pieces`}>
          <ul className="space-y-1.5">
            {board.done.map(entry => (
              <li key={entry.key} className="select-text break-words text-text-primary">
                <FoldLink label={entry.label} link={entry.link} openLink={openLink} />
                {boardDoneDetail(entry, now) && <span className="text-text-tertiary"> · {boardDoneDetail(entry, now)}</span>}
              </li>
            ))}
          </ul>
        </BoardFold>
      )}
      {board.pages.length > 0 && (
        <BoardFold title="Pages" hint={String(board.pages.length)}>
          <ul className="space-y-1.5">
            {board.pages.map((page, index) => (
              <li key={index} className="break-words">
                <FoldLink label={page.label} link={page.link} openLink={openLink} />
                {page.note && <span className="text-text-tertiary"> · {page.note}</span>}
              </li>
            ))}
          </ul>
        </BoardFold>
      )}
      {decisions > 0 && (
        <BoardFold title="Decisions" hint={String(decisions)}>
          <ul className="select-text space-y-1.5 text-text-primary">
            {board.decisions.map((decision, index) => (
              <li key={index} className="break-words">
                {decision.id && <span className="text-text-tertiary">{decision.id} </span>}{decision.item && `${decision.item}: `}{decision.answer}
                {(decision.by || decision.when) && <span className="text-text-tertiary"> · {[decision.by, decision.when].filter(Boolean).join(', ')}</span>}
              </li>
            ))}
            {recordedDecisions.map((decision, index) => <li key={`recorded:${index}`} className="break-words">{decision}</li>)}
          </ul>
        </BoardFold>
      )}
      {children}
    </div>
  );
}

function doneLine(entry: BoardDone, now: number): string {
  const detail = boardDoneDetail(entry, now);
  return detail ? `${entry.label}, ${detail}` : entry.label;
}

/** A closed line at the bottom of the board that opens in place. */
export function BoardFold({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <details className="group border-t border-border-primary">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded py-2.5 text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
        <span>{title}</span>
        {hint && <span className="ml-auto min-w-0 truncate text-xs text-text-tertiary">{hint}</span>}
      </summary>
      <div className="pb-3 pl-5">{children}</div>
    </details>
  );
}

function FoldLink({ label, link, openLink }: { label: string; link?: string; openLink: (url: string) => void }) {
  if (!link) return <span className="text-text-primary">{label}</span>;
  return <button type="button" title={link} onClick={() => openLink(link)} className="break-words rounded text-left text-interactive hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">{label}</button>;
}
