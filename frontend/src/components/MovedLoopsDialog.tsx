import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Gauge, TriangleAlert, Zap } from 'lucide-react';
import type { MovedLoopsNotice } from '../../../shared/types/loop';
import { openCreatedSession } from '../utils/openAfterSwitch';
import { Button } from './ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';

/** How often it looks whether a dialog App doesn't track (an archive confirmation, say) has closed. */
const LOOK_AGAIN_MS = 300;

/**
 * The one-time dialog for people who had Loops: each is now a Session trigger, and where it went
 * (docs/LOOPS.md). Main decides who sees it; closing it any way, or answering the Approvals card,
 * is the end of it. It waits for any other dialog.
 */
export function MovedLoopsDialog({ suppressed }: { suppressed: boolean }) {
  const [notice, setNotice] = useState<MovedLoopsNotice | null>(null);
  const [clear, setClear] = useState(false);
  const gotItRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const bridge = window.electronAPI?.movedLoops;
    if (!bridge) return;
    let done = false;
    const stop = bridge.onSeen(() => {
      done = true;
      setNotice(null);
    });
    void bridge.get().then(response => {
      if (!done && response.success && response.data) setNotice(response.data);
    }).catch(() => undefined);
    return () => {
      done = true;
      stop();
    };
  }, []);

  const waiting = notice !== null && !suppressed && !clear;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      const open = [...document.querySelectorAll('[aria-modal="true"]')].some(dialog => dialog.getClientRects().length > 0);
      if (!open) setClear(true);
    }, LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  if (!notice) return null;

  const { moved, failed } = notice;
  const one = moved.length === 1;
  const target = moved.find(({ session }) => session && !session.archived)?.session;
  const close = () => {
    setNotice(null);
    // Not saved: Pane tells them again at the next start.
    void window.electronAPI.movedLoops?.seen().catch(() => undefined);
  };

  return (
    // A click beside it doesn't close it: it never comes back.
    <Modal isOpen={clear && !suppressed} onClose={close} closeOnOverlayClick={false} showCloseButton={false} initialFocusRef={gotItRef}>
      <ModalHeader
        title={titleOf(moved.length, failed.length)}
        description={moved.length === 0
          ? 'Loops are gone; Session triggers do their job.'
          : `${one ? 'It keeps its schedule' : 'Each keeps its schedule'} and sends its message to a Session’s agent.`}
      />
      <ModalBody className="flex flex-col gap-3.5">
        {moved.length > 0 && (
          <Note tone="info">
            Each run now starts an agent’s turn and uses some of your plan. To pause {one ? 'it' : 'one'}, point at
            the <Zap className="inline h-3.5 w-3.5 align-[-2px]" role="img" aria-label="bolt" /> beside its Session.
          </Note>
        )}
        {failed.map(({ loop, reason }, index) => (
          <Note key={index} tone="warning">
            <strong className="font-semibold">{loop}</strong> did not move. {reason}. Pane tries again at each start.
          </Note>
        ))}
        {moved.length > 0 && (
          <ul aria-label="Where each loop went" tabIndex={0} className="max-h-[404px] flex-shrink-0 divide-y divide-border-primary/70 overflow-y-auto rounded-md bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus">
            {moved.map((item, index) => (
              <li key={index} className="grid grid-cols-[minmax(0,1fr)_16px_172px] items-center gap-2.5 px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-text-primary" title={item.loop}>{item.loop}</div>
                  <div className="mt-px truncate text-xs text-text-tertiary" title={item.schedule}>
                    {item.paused && <><strong className="font-semibold">Still paused</strong> · </>}{item.schedule}
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-text-tertiary" role="img" aria-label="went to" />
                <Destination loop={item.loop} session={item.session} />
              </li>
            ))}
          </ul>
        )}
      </ModalBody>
      <ModalFooter>
        {target && (
          <Button size="sm" variant="secondary" onClick={() => {
            close();
            // The Session store shows its own opening errors.
            void openCreatedSession(target.id).catch(() => undefined);
          }}>Show me</Button>
        )}
        <Button ref={gotItRef} size="sm" onClick={close}>Got it</Button>
      </ModalFooter>
    </Modal>
  );
}

function titleOf(moved: number, failed: number): string {
  if (moved === 0) return failed === 1 ? 'Your loop could not move to a Session trigger' : `Your ${failed} loops could not move to Session triggers`;
  if (failed > 0) return `${moved} of your ${moved + failed} loops ${moved === 1 ? 'is now a Session trigger' : 'are now Session triggers'}`;
  return moved === 1 ? 'Your loop is now a Session trigger' : `Your ${moved} loops are now Session triggers`;
}

function Destination({ loop, session }: Pick<MovedLoopsNotice['moved'][number], 'loop' | 'session'>) {
  if (!session) return <div className="truncate text-sm text-text-tertiary">A deleted Session</div>;
  if (session.isNew && session.name === loop) return <div className="truncate text-sm text-text-tertiary">New Session, same name</div>;
  return <div className="truncate text-sm text-text-primary" title={session.name}>{session.name}</div>;
}

function Note({ tone, children }: { tone: 'info' | 'warning'; children: ReactNode }) {
  const Icon = tone === 'info' ? Gauge : TriangleAlert;
  return (
    <div className={`flex flex-shrink-0 items-start gap-2.5 rounded-md px-3 py-2.5 text-sm leading-[1.45] text-text-primary ${tone === 'info' ? 'bg-interactive/10' : 'bg-status-warning/10'}`}>
      <Icon className={`mt-0.5 h-4 w-4 flex-shrink-0 ${tone === 'info' ? 'text-interactive' : 'text-status-warning'}`} aria-hidden="true" />
      <p className="min-w-0 [overflow-wrap:anywhere]">{children}</p>
    </div>
  );
}
