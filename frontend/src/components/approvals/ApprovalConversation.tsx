import { Fragment, useState, type ReactNode } from 'react';
import { Pencil, User } from 'lucide-react';
import type { NotifyItem } from '../../../../shared/types/notify';
import { approvalRounds, type ApprovalRound, type VersionChange } from '../../../../shared/approvalConversation';
import { sentenceStart } from '../../../../shared/approvalStatus';
import { relativeAge } from '../notify/notifyFormat';
import { getCliBrandIcon } from '../ui/brandIconRegistry';

/**
 * Under an approval's options: what the person said, what the asker answered, and what each new
 * version changed. Nothing when nobody said or changed anything. Only the latest round shows at first.
 */
export function ApprovalConversation({ item, now }: { item: NotifyItem; now: number }) {
  const [showAll, setShowAll] = useState(false);
  const rounds = approvalRounds(item);
  // What the person just sent, until the version that answers it.
  const pending = item.state === 'waiting' ? item.reply : undefined;
  if (rounds.length === 0 && !pending?.text) return null;
  const hidden = showAll ? 0 : Math.max(0, rounds.length - 1);
  return (
    <section aria-label="Conversation" className="mt-5 flex flex-col gap-3.5 border-t border-border-primary pt-4" data-testid="approval-conversation">
      {hidden > 0 && (
        <button type="button" onClick={() => setShowAll(true)} className="self-start text-[13px] text-interactive-on-tint hover:underline" data-testid="approval-conversation-earlier">
          Show {hidden} earlier {hidden === 1 ? 'update' : 'updates'}
        </button>
      )}
      {rounds.slice(hidden).map((round) => <Round key={round.version} round={round} agent={item.source.agent} now={now} />)}
      {pending?.text && <Message icon={<User className="h-3.5 w-3.5" />} name="You" at={relativeAge(pending.at, now)} testId="approval-said"><p className="whitespace-pre-wrap">{pending.text}</p></Message>}
    </section>
  );
}

function Round({ round, agent, now }: { round: ApprovalRound; agent: string; now: number }) {
  const [open, setOpen] = useState(false);
  const { said, putAs, lines, changes, summary } = round;
  const at = relativeAge(round.at, now);
  return (
    <>
      {said && <Message icon={<User className="h-3.5 w-3.5" />} name="You" testId="approval-said"><p className="whitespace-pre-wrap">{said}</p></Message>}
      <Message icon={getCliBrandIcon(agent, 'h-3.5 w-3.5') ?? <Pencil className="h-3 w-3" />} name={sentenceStart(round.by)} at={at} testId="approval-answered">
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
