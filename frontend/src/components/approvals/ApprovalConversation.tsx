import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronsUpDown, CircleAlert, Clock, LoaderCircle, MessageSquare, Pencil, Plus, User } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { NotifyItem, NotifyTalkEntry } from '../../../../shared/types/notify';
import { answerMarkdown, approvalTimeline, foldedTalk, newestReply, submittedNote, type ApprovalRound, type VersionChange } from '../../../../shared/approvalConversation';
import { askingAgent, isSubmission, speakerName, speakerProfile, talkLine, type TalkLine } from '../../../../shared/approvalTalk';
import { splitAttached } from '../../../../shared/attachedFiles';
import { cn } from '../../utils/cn';
import { initialsOf } from '../../utils/initials';
import { isWebLink } from '../../utils/openLink';
import { runPauseAction } from '../../utils/pause';
import { useConfigStore } from '../../stores/configStore';
import { relativeAge } from '../notify/notifyFormat';
import { ProfileAvatar } from '../profiles/ProfileAvatar';
import { getCliBrandIcon } from '../ui/brandIconRegistry';
import { linkPane } from './ApprovalPageFrame';
import { APPROVAL_SCROLLER } from './approvalDom';
import { CommentFiles, type OpenCommentImages } from './CommentFiles';
import { openImageViewer } from './imageViewer/imageViewerStore';
import { LongWords } from './LongWords';
import '../agentChat/agentChat.css';
import './approvalTalk.css';

/**
 * Under an approval's options, on one line that starts at them: what the person said, what the agent
 * answered, what each new version changed, where the person's last words stand, and `add`, the box for
 * the next comment. Nothing when there is none of these. `saying` is a comment still on its way to the host.
 */
export function ApprovalConversation({ item, now, saying, add }: { item: NotifyItem; now: number; saying?: string; add?: ReactNode }) {
  const [showAll, setShowAll] = useState(false);
  const timeline = approvalTimeline(item);
  // New words keep the end of the talk in view: always one's own, an agent's only when it was in view.
  const end = useRef<HTMLSpanElement>(null);
  const height = useRef(0);
  useLayoutEffect(() => {
    const scroller = end.current?.closest(APPROVAL_SCROLLER);
    if (!scroller) return;
    const wasAtEnd = height.current > 0 && scroller.scrollTop + scroller.clientHeight >= height.current - 40;
    if (saying || wasAtEnd) scroller.scrollTop = scroller.scrollHeight;
    height.current = scroller.scrollHeight;
  });
  // Opening or folding a message is no new words.
  const talks = timeline.length > 0;
  useLayoutEffect(() => {
    const scroller = end.current?.closest(APPROVAL_SCROLLER);
    if (!scroller || !end.current?.parentElement) return;
    const observer = new ResizeObserver(() => { height.current = scroller.scrollHeight; });
    observer.observe(end.current.parentElement);
    return () => observer.disconnect();
  }, [talks]);
  // What an older screen sent as a reply, until the version that answers it.
  const pending = item.state === 'waiting' && !isSubmission(item) ? item.reply : undefined;
  const status = saying ? { text: `Sending to ${askingAgent(item)}`, moving: true, tone: 'muted' as const } : talkLine(item, now);
  if (timeline.length === 0 && !pending?.text && !saying && !add) return null;
  const fold = foldedTalk(timeline);
  const hidden = showAll ? 0 : fold.from;
  const newest = newestReply(timeline) - hidden;
  return (
    <section aria-label="Conversation" className={cn(item.ui === 'ask' && 'mt-3')} data-testid="approval-conversation">
      {hidden > 0 && (
        <TalkRow small mark={<ChevronsUpDown className="h-4 w-4" />}>
          <button type="button" onClick={() => setShowAll(true)} className="text-[14px] leading-[22px] text-interactive-on-tint hover:underline" data-testid="approval-conversation-earlier">
            Show {fold.earlier} earlier {fold.earlier === 1 ? 'comment' : 'comments'}
          </button>
        </TalkRow>
      )}
      {timeline.slice(hidden).map((entry, at) => ('round' in entry
        ? <Round key={`${item.id}:v${entry.round.version}`} round={entry.round} item={item} now={now} newest={at === newest} />
        : <Said key={`${item.id}:${entry.said.id}`} said={entry.said} item={item} now={now} newest={at === newest} />))}
      {pending?.text && <You item={item} at={relativeAge(pending.at, now)} text={pending.text} />}
      {saying && <You item={item} text={saying} />}
      {status && <TalkStatus line={status} item={item} />}
      {add}
      <span ref={end} aria-hidden="true" />
    </section>
  );
}

/** One stop on the line: its mark, and what it says beside it. `small` marks have no badge. */
function TalkRow({ mark, small, testId, children }: { mark: ReactNode; small?: boolean; testId?: string; children: ReactNode }) {
  return (
    <div className="talk-row" data-small={small} data-testid={testId}>
      <div className="talk-rail text-text-tertiary" aria-hidden="true">{small ? <span className="talk-mark">{mark}</span> : mark}</div>
      <div className="talk-body">{children}</div>
    </div>
  );
}

/** The person: their initials from the git name Pane keeps, else a person. */
function PersonBadge() {
  const initials = initialsOf(useConfigStore((state) => state.config?.analytics?.gitUserName));
  return <span className="talk-mark rounded-full bg-interactive/[0.16] text-[11px] font-semibold text-interactive-on-tint" data-testid="approval-person">{initials || <User className="h-3.5 w-3.5" />}</span>;
}

/** `by` said the words beside it; without it, whoever has the person's. `small` leads a line of a row. */
export function AgentMark({ item, by, small }: { item: NotifyItem; by?: string; small?: boolean }) {
  const profile = speakerProfile(item, by);
  if (profile) return <ProfileAvatar profileRef={profile} size={small ? 14 : 26} className="shrink-0" />;
  if (small) return <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-text-tertiary" aria-hidden="true">{getCliBrandIcon(item.source.agent, 'h-3.5 w-3.5') ?? <MessageSquare className="h-3 w-3" />}</span>;
  return <span className="talk-mark rounded-[7px] bg-surface-tertiary text-text-primary">{getCliBrandIcon(item.source.agent, 'h-4 w-4') ?? <MessageSquare className="h-3.5 w-3.5" />}</span>;
}

/** The line's end: a plus until the box is used, then the person's badge beside it. */
export function AddComment({ onOpen, children }: { onOpen: () => void; children: ReactNode }) {
  return (
    <div className="talk-row talk-add" data-testid="approval-add-comment">
      <div className="talk-rail" aria-hidden="true">
        <button type="button" tabIndex={-1} onClick={onOpen} className="talk-mark talk-plus rounded-full text-text-secondary"><Plus className="h-3.5 w-3.5" /></button>
        <PersonBadge />
      </div>
      <div className="talk-body">{children}</div>
    </div>
  );
}

export const openCommentImages: OpenCommentImages = (item, list, at) => openImageViewer({ itemId: item.id, tabKey: list[at].tabKey, src: list[at].src, list });

function You({ item, at, text, note }: { item: NotifyItem; at?: string; text: string; note?: string }) {
  const { words, files } = splitAttached(text);
  return (
    <TalkRow mark={<PersonBadge />} testId="approval-said">
      <div className="talk-box rounded-xl border border-border-primary bg-surface-secondary px-3.5 py-2">
        <Words name="You" at={at}>
          {words && <LongWords><p className="whitespace-pre-wrap">{words}</p></LongWords>}
          <CommentFiles item={item} files={files} onOpen={openCommentImages} />
          {note && <p className="text-[13px] text-text-secondary">{note}</p>}
        </Words>
      </div>
    </TalkRow>
  );
}

function Said({ said, item, now, newest }: { said: NotifyTalkEntry; item: NotifyItem; now: number; newest: boolean }) {
  const at = relativeAge(said.at, now);
  if (said.by) return <Answer item={item} by={said.by} at={at}><AgentWords item={item} text={said.text} newest={newest} /></Answer>;
  return <You item={item} at={at} note={submittedNote(said)} text={said.text} />;
}

/** Beside a card that waits on its agent: a ring while it may still answer soon, an amber clock once that took 15 minutes. */
export function HeldIcon({ late, className = 'h-3.5 w-3.5' }: { late: boolean; className?: string }) {
  return late ? <Clock className={cn(className, 'text-status-warning')} aria-hidden="true" /> : <LoaderCircle className={cn(className, 'chat-spin text-text-tertiary')} aria-hidden="true" />;
}

/** The agent's place in the talk while the person's words wait on it. */
function TalkStatus({ line, item }: { line: TalkLine; item: NotifyItem }) {
  const Icon = line.moving ? LoaderCircle : line.tone === 'warning' ? CircleAlert : Clock;
  const start = item.elsewhere || item.unreachable ? undefined : line.start;
  return (
    <TalkRow mark={<AgentMark item={item} />}>
      <div className={cn('text-[14px] leading-[26px]', line.tone === 'warning' ? 'text-status-warning-on-tint' : 'text-text-secondary')} data-testid="approval-talk-status" data-moving={line.moving} role="status">
        <p>{line.text} <span className="ml-1 inline-flex h-4 w-4 items-center justify-center align-[-3px]" aria-hidden="true"><Icon className={cn('h-3.5 w-3.5', line.moving && 'chat-spin')} /></span></p>
        {start && (
          <button type="button" onClick={() => void runPauseAction({ kind: 'panel', id: start }, false)} data-testid="approval-start-agent"
            className="mt-1.5 inline-flex h-8 items-center rounded-lg border border-border-secondary px-3 text-[13px] font-medium text-text-primary hover:bg-surface-hover">
            Start {askingAgent(item)}
          </button>
        )}
      </div>
    </TalkRow>
  );
}

function Round({ round, item, now, newest }: { round: ApprovalRound; item: NotifyItem; now: number; newest: boolean }) {
  const [open, setOpen] = useState(false);
  const { said, putAs, lines, changes, summary } = round;
  const at = relativeAge(round.at, now);
  return (
    <>
      {said && <You item={item} text={said} />}
      <Answer item={item} by={round.by} at={at}>
        {putAs && <p className="text-[13px] text-text-secondary" data-testid="approval-put-as">On your question, as the agent put it: {putAs}</p>}
        <AgentWords item={item} text={lines.join('\n')} newest={newest} />
      </Answer>
      {summary && (
        <TalkRow small mark={<Pencil className="h-4 w-4" />} testId="approval-changes">
          <div className="text-[14px] leading-[22px] text-text-secondary">
            {summary} · <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-interactive-on-tint hover:underline" data-testid="approval-see-changes">{open ? 'Hide' : 'See'} what changed</button>
            {open && (
              <div className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-text-secondary" data-testid="approval-diff">
                {changes.map((change, index) => <Fragment key={index}><span className="text-text-tertiary">{change.kind}</span><span className="min-w-0 break-words"><Change change={change} /></span></Fragment>)}
              </div>
            )}
          </div>
        </TalkRow>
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

function Answer({ item, by, at, children }: { item: NotifyItem; by: string; at: string; children: ReactNode }) {
  return <TalkRow mark={<AgentMark item={item} by={by} />} testId="approval-answered"><Words name={speakerName(item, by)} at={at}>{children}</Words></TalkRow>;
}

const REMARK_PLUGINS = [remarkGfm];
const COMPONENTS: Components = {
  // Web and mail links only, as in an approval's page; LinkPopoverHost opens a web one.
  a: ({ href = '', children }) => (isWebLink(href) || /^mailto:/iu.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>),
  // Nothing loads from the network.
  img: ({ alt }) => <>{alt}</>,
};

/** An agent's words, drawn as a chat draws them. The person's own are never Markdown. */
function AgentWords({ item, text, newest }: { item: NotifyItem; text: string; newest: boolean }) {
  return (
    <LongWords whole={newest}>
      <div className="chat-markdown" data-link-pane={linkPane(item) ?? ''}>
        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS}>{answerMarkdown(text)}</ReactMarkdown>
      </div>
    </LongWords>
  );
}

function Words({ name, at, children }: { name: string; at?: string; children: ReactNode }) {
  return (
    <div className="talk-words break-words text-[14px] leading-[22px] text-text-primary">
      <p className="font-semibold">{name}{at && <span className="ml-1.5 font-normal text-text-tertiary">{at}</span>}</p>
      {children}
    </div>
  );
}
