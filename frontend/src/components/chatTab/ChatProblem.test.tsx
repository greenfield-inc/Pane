import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatProblem } from './ChatProblem';

const exited = { code: 'exited' as const, message: 'The agent exited (code 1).', next: 'Press Restart.', action: 'restart' as const };
const noop = () => undefined;

describe('ChatProblem', () => {
  it('offers Restart by default', () => {
    expect(renderToStaticMarkup(<ChatProblem problem={exited} agent="Claude" busy={false} onRestart={noop} onSignIn={noop} onInstall={noop} />)).toContain('>Restart<');
  });

  it('keeps the reason but leaves restarting to its owner when restart is off (Autopilot\'s Start, review QA)', () => {
    const html = renderToStaticMarkup(<ChatProblem problem={exited} agent="Claude" busy={false} restart={false} onRestart={noop} onSignIn={noop} onInstall={noop} />);
    expect(html).toContain('The agent exited (code 1).');
    expect(html).not.toContain('>Restart<');
    expect(html).not.toContain('>Retry<');
    expect(html).not.toContain('Press Restart.');
    expect(html).toContain('Press Start above to start it again.');
  });

  // T-110 (D-3): a Session's lead whose snapshot Agent Farm refused offers Reload profile, which takes a new one.
  it('offers Reload profile and restart first when the tab can reload, and only Restart when it can\'t', () => {
    const refused = { code: 'failed' as const, message: 'Agent Farm can\'t start greenfield/orchestrator from its snapshot.', next: 'Press Reload profile.', action: 'reload-profile' as const };
    const lead = renderToStaticMarkup(<ChatProblem problem={refused} agent="Claude" busy={false} onRestart={noop} onSignIn={noop} onInstall={noop} onReloadProfile={noop} />);
    expect(lead).toMatch(/chat-button-primary[^>]*>Reload profile and restart</);
    expect(lead).toMatch(/chat-button-outline[^>]*>Restart</);
    const elsewhere = renderToStaticMarkup(<ChatProblem problem={refused} agent="Claude" busy={false} onRestart={noop} onSignIn={noop} onInstall={noop} />);
    expect(elsewhere).not.toContain('Reload profile and restart<');
  });

  // A phone has no sign-in dialog, and a terminal tab for an added account's sign-in is refused (PR #2235).
  it('offers to sign in to an account only where the dialog is', () => {
    const signedOut = { code: 'signed-out' as const, message: 'The account Claude · side isn\'t signed in.', next: 'On that computer, sign in to it.' };
    const phone = renderToStaticMarkup(<ChatProblem problem={signedOut} agent="Claude" busy={false} onRestart={noop} onSignIn={noop} onInstall={noop} />);
    expect(phone).toContain('On that computer, sign in to it.');
    expect(phone).not.toContain('>Sign in');
    const desktop = renderToStaticMarkup(<ChatProblem problem={signedOut} agent="Claude" busy={false} signsInHere onRestart={noop} onSignIn={noop} onInstall={noop} />);
    expect(desktop).toContain('>Sign in…<');
  });
});
