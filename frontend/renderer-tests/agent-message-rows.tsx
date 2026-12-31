import { createRoot } from 'react-dom/client';
import type { ChatTurn } from '../../shared/chatTabPresentation';
import type { AgentMessageParty, AgentMessageRecord } from '../../shared/types/agentMessages';
import { ChatTurnView } from '../src/components/chatTab/ChatTurns';
import { AgentMessagesContext, type AgentMessagesView } from '../src/components/chatTab/agentMessagesContext';
import '../src/index.css';
import '../src/components/agentChat/agentChat.css';
import '../src/components/chatTab/chatTab.css';

// A Session orchestrator's chat with its own workers' messages as one-line rows, in every state:
// answered, waiting, sending, not delivered, a long name, a worker's message, and a reply's jump.
// The first turn sent five, so they are one group (D-92); a later turn sent two more, a newer group.
// ?theme=dark for the dark theme; the test sets the width. ?until=first stops before that later turn,
// as the chat was before it sent anything more.
const params = new URLSearchParams(location.search);
const dark = params.get('theme') === 'dark';
const early = params.get('until') === 'first';
document.documentElement.classList.add(dark ? 'dark' : 'light');

const SESSION = 'S1';
const ORCH: AgentMessageParty = { panelId: 'orch', paneId: 'workspace', sessionId: SESSION, name: 'the "Pane work" Session orchestrator', orchestrator: true };
const worker = (id: string, name: string): AgentMessageParty => ({ panelId: id, paneId: `${id}-pane`, sessionId: SESSION, name: `${name} (in the "Pane work" Session)`, orchestrator: false });
const KEYBOARD = worker('keyboard', 'keyboard-input-research');
const LONG = worker('long', 'windows-conpty-resize-regression-investigation-and-fix');
const at = '2026-12-06T15:49:00.000Z';
const message = (number: number, receiver: AgentMessageParty, text: string, overrides: Partial<AgentMessageRecord> = {}): AgentMessageRecord => ({
  ref: `M-${number}`, number, kind: 'message', replyTo: null, sender: ORCH, receiver, text, state: 'delivered',
  deliveredVia: 'tab', undeliveredReason: null, replies: [], createdAt: at, deliveredAt: at, answeredAt: null, ...overrides,
});
const answered = message(1, KEYBOARD, 'Read and follow briefs/keyboard-input-research.md', { state: 'answered', replies: ['M-2'], answeredAt: at });
const reply = message(2, ORCH, 'Three findings so far: IME composition is dropped in the terminal on Windows, and two more.\n\nDetails in the report.', { kind: 'reply', replyTo: 'M-1', sender: KEYBOARD });
const waiting = message(7, KEYBOARD, 'Also check dead keys on the German layout before you report.');
const sending = message(8, KEYBOARD, 'One more: compare with the bundled ConPTY.', { state: 'sending', deliveredVia: null });
const failed = message(9, KEYBOARD, 'Send me the findings file.', { state: 'undelivered', undeliveredReason: 'its tab was closed before Pane could type it', deliveredVia: null });
const long = message(10, LONG, 'Start with the resize repro.');
const later = [message(20, KEYBOARD, 'Thanks. Write the three findings up.'), message(21, LONG, 'Hold the resize work until the findings land.')];
const incoming = message(11, ORCH, 'The German layout repro is ready: dead keys are swallowed after a resize.', { sender: KEYBOARD });

const view: AgentMessagesView = {
  panelId: 'orch', available: true, byRef: new Map([answered, reply, waiting, sending, failed, long, incoming, ...(early ? [] : later)].map(record => [record.ref, record])),
  sentByTurn: new Map([['t1', [answered, waiting, sending, failed, long]], ...(early ? [] : [['t3', later] as const])]), shownHere: new Set(), attempts: new Map(), approvals: [],
};
const user = (id: string, text: string) => ({ id: `user:${id}`, role: 'user' as const, parts: [{ type: 'text' as const, text }] });
const turns: ChatTurn[] = [
  { id: 't1', running: false, startedAt: at, endedAt: at, user: user('t1', 'Kick off the keyboard research.'),
    items: [{ type: 'text', id: 't1:text', text: 'The keyboard research is running. I will fold its findings into the PR as they land.' }] },
  { id: 't2', running: false, startedAt: at, endedAt: at, items: [{ type: 'thought', id: 't2:thought', text: 'Reading the repro.' }, { type: 'text', id: 't2:text', text: 'Noted the German layout repro.' }],
    user: user('t2', `${incoming.text}\n\nReply with runpane reply M-11 "…": it reaches ${KEYBOARD.name}, who never sees your own chat.`) },
  { id: 't3', running: false, startedAt: at, endedAt: '2026-12-06T15:49:27.000Z', items: [{ type: 'thought', id: 't3:thought', text: 'Reading the reply.' }, { type: 'text', id: 't3:text', text: 'Three findings are in; two more to come.' }],
    user: user('t3', `reply: M-1 → "${reply.text}" (from ${KEYBOARD.name}) [M-2] — if a waiting command already returned this reply, act on it once.`) },
];

createRoot(document.getElementById('root')!).render(
  <AgentMessagesContext.Provider value={view}>
    <div className="agent-chat chat-tab" style={{ minHeight: '100vh', background: 'var(--chat-background)', color: 'var(--chat-foreground)' }}>
      <div className="chat-column" data-testid="rows">
        <div className="chat-turns">{turns.map((turn, index) => <ChatTurnView key={turn.id} turn={turn} waiting={new Set()} actions={{}} latest={index === turns.length - 1} />)}</div>
      </div>
    </div>
  </AgentMessagesContext.Provider>,
);
