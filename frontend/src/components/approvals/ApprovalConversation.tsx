import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, Clock, LoaderCircle, Pencil, User } from 'lucide-react';
import type { NotifyItem, NotifyTalkEntry } from '../../../../shared/types/notify';
import { approvalTimeline, type ApprovalRound, type VersionChange } from '../../../../shared/approvalConversation';
import { isSubmission, speakerName, talkLine, type TalkLine } from '../../../../shared/approvalTalk';
import { cn } from '../../utils/cn';
import { runPauseAction } from '../../utils/pause';
import { relativeAge } from '../notify/notifyFormat';
import { getCliBrandIcon } from '../ui/brandIconRegistry';
import '../agentChat/agentChat.css';

/**
 * Under an approval's options: what the person said, what the agent answered, what each new version
 * changed, and where the person's last words stand. Nothing when nobody said or changed anything.
 * Updates before the latest one fold away at first. `saying` is a comment still on its way to the host.
 */
export function ApprovalConversation({ item, now, saying }: { item: NotifyItem; now: number; saying?: string }) {
  const [showAll, setShowAll] = useState(false);
  const timeline = approvalTimeline(item);
  // New words keep the end of the talk in view: always one's own, an agent's only when it was in view.
  const end = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  useEffect(() => {
    const scroller = end.current?.closest('[data-testid="approval-qa"]');
    if (!scroller) return;
    const wasAtEnd = height.current > 0 && scroller.scrollTop + scroller.clientHeight >= height.current - 40;
    if (saying || wasAtEnd) scroller.scrollTop = scroller.scrollHeight;
    height.current = scroller.scrollHeight;
  });
  // What an older screen sent as a reply, until the version that answers it.
  const pending = item.state === 'waiting' && !isSubmission(item) ? item.reply : undefined;
  const status = saying ? { text: `Sending to ${item.source.agent}`, moving: true, tone: 'muted' as const } : talkLine(item);
  if (timeline.length === 0 && !pending?.text && !saying) return null;
  const latest = timeline.reduce((last, entry, at) => ('round' in entry ? at : last), 0);
  const hidden = showAll ? 0 : latest;
  return (
    <section aria-label="Conversation" className="mt-5 flex flex-col gap-3.5 border-t border-border-primary pt-4" data-testid="approval-conversation">
      {hidden > 0 && (
        <button type="button" onClick={() => setShowAll(true)} className="self-start text-[13px] text-interactive-on-tint hover:underline" data-testid="approval-conversation-earlier">
          Show {hidden} earlier {hidden === 1 ? 'update' : 'updates'}
        </button>
      )}
      {timeline.slice(hidden).map((entry) => ('round' in entry
        ? <Round key={`v${entry.round.version}`} round={entry.round} item={item} now={now} />
        : <Said key={entry.said.id} said={entry.said} item={item} now={now} />))}
      {pending?.text && <You at={relativeAge(pending.at, now)}>{pending.text}</You>}
      {saying && <You>{saying}</You>}
      {status && <TalkStatus line={status} item={item} />}
      <div ref={end} className="-mt-3.5" aria-hidden="true" />
    </section>
  );
}

function You({ at, children, note }: { at?: string; children: ReactNode; note?: string }) {
  return (
    <Message icon={<User className="h-3.5 w-3.5" />} name="You" at={at} testId="approval-said">
      {children && <p className="whitespace-pre-wrap">{children}</p>}
      {note && <p className="text-[13px] text-text-secondary">{note}</p>}
    </Message>
  );
}

function Said({ said, item, now }: { said: NotifyTalkEntry; item: NotifyItem; now: number }) {
  const at = relativeAge(said.at, now);
  if (said.by) return <Message icon={agentIcon(item)} name={speakerName(item, said.by)} at={at} testId="approval-answered"><p className="whitespace-pre-wrap">{said.text}</p></Message>;
  const picks = said.picks?.filter(Boolean) ?? [];
  return <You at={at} note={said.submitted && (picks.length > 0 ? `Submitted with ${picks.map(pick => `“${pick}”`).join(' and ')}` : 'Submitted')}>{said.text}</You>;
}

/** The agent's place in the talk while the person's words wait on it. */
function TalkStatus({ line, item }: { line: TalkLine; item: NotifyItem }) {
  const Icon = line.moving ? LoaderCircle : line.tone === 'warning' ? CircleAlert : Clock;
  const start = item.elsewhere || item.unreachable ? undefined : line.start;
  return (
    <div className="grid grid-cols-[22px_1fr] gap-x-2.5" data-testid="approval-talk-status" data-moving={line.moving} role="status">
      <span className="flex h-[22px] w-[22px] items-center justify-center text-text-tertiary" aria-hidden="true">
        <Icon className={cn('h-4 w-4', line.moving && 'chat-spin', line.tone === 'warning' && 'text-status-warning-on-tint')} />
      </span>
      <div className={cn('min-w-0 text-[14px] leading-[22px]', line.tone === 'warning' ? 'text-status-warning-on-tint' : 'text-text-secondary')}>
        <p>{line.text}</p>
        {start && (
          <button type="button" onClick={() => void runPauseAction({ kind: 'panel', id: start }, false)} data-testid="approval-start-agent"
            className="mt-1.5 inline-flex h-8 items-center rounded-lg border border-border-secondary px-3 text-[13px] font-medium text-text-primary hover:bg-surface-hover">
            Start {item.source.agent}
          </button>
        )}
      </div>
    </div>
  );
}

function agentIcon(item: NotifyItem): ReactNode {
  return getCliBrandIcon(item.source.agent, 'h-3.5 w-3.5') ?? <Pencil className="h-3 w-3" />;
}

function Round({ round, item, now }: { round: ApprovalRound; item: NotifyItem; now: number }) {
  const [open, setOpen] = useState(false);
  const { said, putAs, lines, changes, summary } = round;
  const at = relativeAge(round.at, now);
  return (
    <>
      {said && <You>{said}</You>}
      <Message icon={agentIcon(item)} name={speakerName(item, round.by)} at={at} testId="approval-answered">
        {putAs && <p className="text-[13px] text-text-secondary" data-testid="approval-put-as">On your question, as the agent put it: {putAs}</p>}
        {lines.length === 1 ? <p>{lines[0]}</p> : <ul className="list-disc pl-5">{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>}
      </Message>
      {summary && (
        <div className="grid grid-cols-[22px_1fr] gap-x-2.5 text-[13px] leading-5 text-text-tertiary" data-testid="approval-changes">
          <span className="flex h-5 items-center justify-center" aria-hidden="true"><Pencil className="h-3.5 w-3.5" /></span>
          <div className="min-w-0">
            {summary} · <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-interactive-on-tint hover:underline" data-testid="approval-see-changes">{open ? 'Hide' : 'See'} what changed</button>
            {open && (
              <div className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-text-secondary" data-testid="approval-diff">
                {changes.map((change, index) => <Fragment key={index}><span className="text-text-tertiary">{change.kind}</span><span className="min-w-0 break-words"><Change change={change} /></span></Fragment>)}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function Change({ change: { kind, label, was, words } }: { change: VersionChange }) {
  const name = <span className="font-semibold text-text-primary">{label}</span>;
  if (was !== undefined) return <><s className="text-text-tertiary">{was}</s> {kind === 'Renamed' ? 'to' : 'with'} {name}</>;
  return (
    <>
      {name}
      {words && <> {words.before}{words.added && <ins className="rounded-sm bg-status-success/10 px-0.5 text-status-success-on-tint no-underline">{words.added.trim()}</ins>} {words.after}</>}
    </>
  );
}

function Message({ icon, name, at, testId, children }: { icon: ReactNode; name: string; at?: string; testId: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[22px_1fr] gap-x-2.5" data-testid={testId}>
      <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full bg-surface-tertiary text-text-secondary" aria-hidden="true">{icon}</span>
      <div className="min-w-0 break-words text-[14px] leading-[1.55] text-text-primary">
        <p className="text-[13px] font-semibold leading-[22px]">{name}{at && <span className="ml-1.5 font-normal text-text-tertiary">{at}</span>}</p>
        {children}
      </div>
    </div>
  );
}
