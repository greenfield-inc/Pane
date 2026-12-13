import { useEffect, useState } from 'react';
import type { ChatTabContextUsage, ChatTabTask } from '../../../../shared/types/chatTab';
import type { WorkingAgent } from '../../../../shared/chatTabPresentation';
import { contextLeft, prStateName, taskAge } from '../../../../shared/chatStatusBar';
import { Dropdown } from '../ui/Dropdown';
import { ComposerTooltip } from '../agentChat/ComposerTooltip';

/** The pull request of the chat's Pane, when it has one. */
export interface ChatStatusPullRequest { number: number; url?: string; state?: string; draft?: boolean }

/** Re-renders every 15s while tasks run, so their ages move. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** What is left of the context window, once the conversation has used some. */
function usedContext(context: ChatTabContextUsage | undefined) {
  return context?.used ? contextLeft(context) : undefined;
}

const RING_RADIUS = 6.5;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** How full the context window is, as a ring: there once the conversation has used some, amber when little is left. */
export function ChatContextRing({ context, onClear }: { context?: ChatTabContextUsage; onClear?: () => void }) {
  const left = usedContext(context);
  if (!left) return null;
  const name = `Context: ${left.percent}% left`;
  return <Dropdown className="chat-status-anchor chat-context-anchor" menuClassName="composer-menu" position="top-right" width="lg" items={[]} formLabel="Context left"
    trigger={<ComposerTooltip content={`${left.percent}% of context left · ${left.detail}`}>
      <button type="button" className="chat-context-ring" data-testid="chat-context-ring" data-tone={left.low ? 'warning' : undefined} aria-label={name}>
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" strokeWidth="2.2" aria-hidden>
          <circle cx="9" cy="9" r={RING_RADIUS} className="chat-context-track" />
          <circle cx="9" cy="9" r={RING_RADIUS} className="chat-context-used" strokeDasharray={`${RING_LENGTH * (100 - left.percent) / 100} ${RING_LENGTH}`} />
        </svg>
      </button>
    </ComposerTooltip>}
    footer={({ close }) => <div className="chat-status-panel">
      <p className="chat-status-panel-title">{left.percent}% of context left</p>
      <div className="chat-status-meter" aria-hidden><span style={{ width: `${left.percent}%` }} data-tone={left.low ? 'warning' : undefined} /></div>
      <p className="chat-status-panel-muted">{left.detail}.{left.low ? ' The agent will compact or stop soon.' : ''}</p>
      {onClear && <button type="button" className="chat-status-button self-start" onClick={() => { close(); onClear(); }}>Clear conversation</button>}
    </div>} />;
}

export interface ChatStatusBarProps {
  /** Shows the context ring at the end, for a chat whose box is hidden or replaced. */
  context?: ChatTabContextUsage;
  tasks?: readonly ChatTabTask[];
  pr?: ChatStatusPullRequest;
  /** The Session's agents actively working, one per tab (D-276): in a Session orchestrator's or Autopilot's chat. */
  agents?: readonly WorkingAgent[];
  /** Opens an agent's tab, or its Pane when the tab is unknown. */
  onOpenAgent?: (paneId: string, panelId?: string) => void;
  phone: boolean;
  onStopTask: (taskId: string) => void;
}

/**
 * The row under the chat box: the agents working in the Session, the Pane's pull request and
 * background tasks, each opening what it names, and the context ring when the box can't show it.
 * With none of them there is no row.
 */
export function ChatStatusBar({ context, tasks = [], pr, agents = [], onOpenAgent, phone, onStopTask }: ChatStatusBarProps) {
  const now = useNow(tasks.length > 0);
  if (!agents.length && !pr && !tasks.length && !usedContext(context)) return null;
  const prState = pr && prStateName(pr.state, pr.draft);
  const prLabel = pr && <>#{pr.number}{prState && !phone && <> · {prState}</>}</>;
  return <div className="chat-statusline" role="toolbar" aria-label="Chat status" data-layout={phone ? 'phone' : 'desktop'}>
    <div className="chat-status-items">
      {agents.length > 0 && <Dropdown className="chat-status-anchor" position="top-left" width="lg" items={[]} formLabel="Agents working"
        trigger={<button type="button" className="chat-status-item" title="Agents working in this Session">{agents.length} working</button>}
        footer={({ close }) => <div className="chat-status-panel">
          <p className="chat-status-panel-title">Working now</p>
          <ul className="chat-status-agents">
            {agents.map((agent, index) => <li key={`${agent.paneId}:${agent.panelId ?? index}`}>
              <button type="button" disabled={!onOpenAgent} onClick={() => { close(); onOpenAgent?.(agent.paneId, agent.panelId); }}
                title={onOpenAgent ? `Open ${agent.title ? `${agent.name} › ${agent.title}` : agent.name}` : undefined}>
                <span className="chat-status-agent-name">{agent.name}</span>
                {agent.title && <span className="chat-status-panel-muted">{agent.title}</span>}
              </button>
            </li>)}
          </ul>
        </div>} />}
      {pr && (pr.url
        ? <a className="chat-status-item" href={pr.url} target="_blank" rel="noreferrer" title={`Open pull request #${pr.number}${prState ? ` (${prState})` : ''}`}>{prLabel}</a>
        : <span className="chat-status-item">{prLabel}</span>)}
      {tasks.length > 0 && <Dropdown className="chat-status-anchor" position="top-left" width="lg" items={[]} formLabel="Background tasks"
        trigger={<button type="button" className="chat-status-item" title="Background tasks">{tasks.length} task{tasks.length === 1 ? '' : 's'}</button>}
        footer={<div className="chat-status-panel">
          <p className="chat-status-panel-title">Running in the background</p>
          <ul className="chat-status-tasks">
            {tasks.map(task => <li key={task.id}>
              <span className="chat-status-task-name" title={task.title ?? task.kind}>{task.title ?? task.kind}</span>
              <span className="chat-status-panel-muted">{taskAge(task.startedAt, now)}</span>
              {task.canStop !== false && <button type="button" className="needs-full-access chat-status-button" onClick={() => onStopTask(task.id)}>Stop</button>}
            </li>)}
          </ul>
        </div>} />}
    </div>
    <ChatContextRing context={context} />
  </div>;
}
