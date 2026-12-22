import type { ChatTabProblem } from '../../../../shared/types/chatTab';

/**
 * Why a chat tab stopped and the one action that gets it going again. It never retries by itself.
 * `restart: false` leaves restarting to the tab's owner, keeping the reason.
 */
export function ChatProblem({ problem, agent, busy, restart = true, signsInHere = false, onRestart, onSignIn, onInstall, onReloadProfile }: {
  problem: ChatTabProblem;
  agent: string;
  busy: boolean;
  restart?: boolean;
  /** Its account signs in through the dialog (AccountSignInDialog). */
  signsInHere?: boolean;
  onRestart: () => void;
  onSignIn: () => void;
  onInstall: (url: string) => void;
  /** A Session's own tab: Reload profile takes a new snapshot when the agent can't start from its old one (T-110). */
  onReloadProfile?: () => void;
}) {
  // The host's next step names this card's Restart or Retry; without them it points at the owner's Start.
  const signsIn = signsInHere || problem.action === 'sign-in';
  const next = restart ? signsInHere ? 'Press Sign in. The chat starts again once you are signed in.' : problem.next
    : signsIn || problem.code === 'signed-out' ? 'Sign in, then press Start above.'
      : problem.action === 'install' ? `Install ${agent}, then press Start above.`
        : 'Press Start above to start it again.';
  return <section role="alert" aria-label="Chat stopped" className="chat-problem" data-code={problem.code}>
    <p className="chat-problem-title">{problem.message}</p>
    <p className="chat-problem-next">{next}</p>
    <div className="chat-problem-actions">
      {signsIn && <button type="button" className="chat-button chat-button-primary" disabled={busy} onClick={onSignIn}>{signsInHere ? 'Sign in…' : 'Sign in in Terminal'}</button>}
      {problem.action === 'reload-profile' && onReloadProfile && <button type="button" className="chat-button chat-button-primary" disabled={busy} onClick={onReloadProfile}>Reload profile and restart</button>}
      {problem.action === 'install' && problem.url && <button type="button" className="chat-button chat-button-primary" disabled={busy} onClick={() => onInstall(problem.url!)}>Install {agent}</button>}
      {restart && problem.code !== 'unsupported-host' && <button type="button" className={`chat-button ${problem.action === 'restart' ? 'chat-button-primary' : 'chat-button-outline'}`} disabled={busy} onClick={onRestart}>{problem.action === 'restart' || problem.action === 'reload-profile' ? 'Restart' : 'Retry'}</button>}
    </div>
  </section>;
}
