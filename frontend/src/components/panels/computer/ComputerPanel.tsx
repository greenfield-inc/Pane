import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { CheckCircle2, Circle, Loader2, Pause, PictureInPicture2 } from 'lucide-react';
import type { ComputerPanelState } from '../../../../../shared/types/computerScreen';
import { LOCAL_MACHINE_ID } from '../../../../../shared/types/machineConnections';
import type { ToolPanel } from '../../../../../shared/types/panels';
import { getActiveRemoteHostId } from '../../../../../shared/types/remoteDaemon';
import { useSessionShow } from '../../../contexts/SessionShowContext';
import { giveKeysTo, noteFocusBefore, useKeyNote } from '../../../services/computerKeyboard';
import { computerOf, computerScreens, useComputerScreens, type ComputerPhase } from '../../../stores/computerScreens';
import { useConfigStore } from '../../../stores/configStore';
import { computerExpandId, useIsExpanded } from '../../../stores/expandedTabStore';
import { useOrchestrationSessionStore } from '../../../stores/orchestrationSessionStore';
import { usePanelStore } from '../../../stores/panelStore';
import { cn } from '../../../utils/cn';
import { formatKeyDisplay } from '../../../utils/hotkeyUtils';
import { ExpandButton } from '../../expand/ExpandButton';
import { ExpandableRegion } from '../../expand/ExpandableRegion';
import { Button } from '../../ui/Button';
import { Kbd } from '../../ui/Kbd';

/** Another computer's screen as a tab (docs/REMOTE_SCREEN.md). */
export function ComputerPanel({ panel, isActive }: { panel: ToolPanel; isActive: boolean }) {
  const computer = computerOf(panel);
  return computer && <ComputerScreenTab panel={panel} computer={computer} isActive={isActive} />;
}

function ComputerScreenTab({ panel, computer, isActive }: { panel: ToolPanel; computer: ComputerPanelState; isActive: boolean }) {
  const { installId, name } = computer;
  const screen = useComputerScreens(state => state.screens[installId]);
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const expandId = computerExpandId(panel.id);
  const expanded = useIsExpanded(expandId);

  // The sidebar cursor passing over a Session opens nothing.
  const { peeking } = useSessionShow();
  const shown = isActive && !peeking;
  useEffect(() => {
    if (shown) return computerScreens.show({ installId, name }, { panelId: panel.id, sessionId: panel.sessionId });
  }, [shown, installId, name, panel.id, panel.sessionId]);

  const phase: ComputerPhase = screen?.phase ?? { kind: 'idle' };
  const pausedFor = screen?.live && screen.live.panelId !== panel.id ? screen.live : null;
  const session = sessions.find(record => record.internalSessionId === panel.sessionId);
  const layout = usePanelStore(state => state.layouts[panel.sessionId]);
  const minimize = () => {
    if (!session || !layout) return;
    const hostId = getActiveRemoteHostId(useConfigStore.getState().config?.remoteDaemon) ?? LOCAL_MACHINE_ID;
    computerScreens.minimize(installId, { panel, hostId, session: { id: session.id, name: session.name }, layout });
  };
  const minimizeButton = (
    <button type="button" onClick={minimize} aria-label="Minimize to a small picture" title="Minimize to a small picture"
      className="rounded p-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle">
      <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
  const paused = pausedFor
    ? `live in ${sessions.find(record => record.internalSessionId === pausedFor.sessionId)?.name ?? 'another Session'}`
    : phase.kind === 'used' ? `${phase.by} is using ${name}` : null;

  return (
    <ExpandableRegion id={expandId} label={name} tools={minimizeButton}>
      <div className="flex h-full flex-col bg-bg-secondary" data-testid="computer-panel" data-phase={pausedFor ? 'paused' : phase.kind}>
        {paused !== null ? (
          <div role="status" className="flex h-9 flex-shrink-0 items-center gap-2 border-b border-border-primary bg-bg-chrome px-3 text-xs text-text-secondary">
            <Pause className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate"><span className="font-semibold text-text-primary">Paused</span> · {paused}</span>
            {!pausedFor && <Button size="sm" className="ml-auto flex-shrink-0 px-2.5 py-0.5 text-xs" onClick={() => computerScreens.takeOver(installId)}>Use it here</Button>}
          </div>
        ) : phase.kind !== 'setup' && !expanded && (
          <div className="flex h-9 flex-shrink-0 items-center justify-end gap-1.5 border-b border-border-primary bg-bg-chrome px-2">
            {minimizeButton}
            <ExpandButton id={expandId} />
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          <Picture installId={installId} name={name} panelId={panel.id} live={screen?.live?.panelId === panel.id} playing={phase.kind === 'live'} size={screen?.size ?? null} />
          {!pausedFor && <ScreenMessage installId={installId} name={name} phase={phase} />}
          <KeyNote installId={installId} name={name} />
        </div>
      </div>
    </ExpandableRegion>
  );
}

/** Where the pointer is on the picture, each way from 0 to 1. */
function pointOn(picture: Element, event: Pick<MouseEvent, 'clientX' | 'clientY'>) {
  const box = picture.getBoundingClientRect();
  const share = (value: number) => Math.min(1, Math.max(0, value));
  return { x: share((event.clientX - box.left) / box.width), y: share((event.clientY - box.top) / box.height) };
}

/**
 * The picture, whole and centred. The live tab has the computer's one canvas; any other tab keeps a copy of the
 * last picture, and a click makes it the live one. While the live picture has focus, the computer has the keyboard.
 */
function Picture({ installId, name, panelId, live, playing, size }: {
  installId: string; name: string; panelId: string;
  /** This tab has the live picture; `playing` says pictures are coming. */
  live: boolean; playing: boolean;
  size: { w: number; h: number } | null;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const copy = useRef<HTMLCanvasElement>(null);
  const [focused, setFocused] = useState(false);
  const inUse = live && playing;
  const hasPicture = size !== null;

  useLayoutEffect(() => {
    const element = surface.current;
    const canvas = computerScreens.canvas(installId);
    if (!live || !element || !canvas) return;
    element.append(canvas);
    return () => { if (canvas.parentElement === element) canvas.remove(); };
  }, [live, installId, hasPicture]);

  useLayoutEffect(() => {
    const to = copy.current;
    const from = computerScreens.canvas(installId);
    if (live || !to || !from?.width) return;
    to.width = from.width;
    to.height = from.height;
    to.getContext('2d')?.drawImage(from, 0, 0);
  }, [live, installId, hasPicture]);

  useEffect(() => {
    if (focused && inUse && surface.current) return giveKeysTo(installId, surface.current);
  }, [focused, inUse, installId]);

  // Scrolling belongs to the computer only while it has the keyboard; React can't cancel a wheel event.
  useEffect(() => {
    const element = surface.current;
    if (!element || !focused || !inUse) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const { height } = element.getBoundingClientRect();
      computerScreens.send(installId, { t: 'scroll', ...pointOn(element, event), dx: -event.deltaX / height, dy: -event.deltaY / height });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [focused, inUse, installId]);

  const onMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    element.focus({ preventScroll: true });
    if (!live) computerScreens.claim(installId, panelId);
    if (!inUse || event.button === 1) return;
    event.preventDefault();
    const button = event.button === 2 ? 'right' as const : 'left' as const;
    const count = event.detail;
    computerScreens.send(installId, { t: 'down', ...pointOn(element, event), button, count });
    // Followed past the picture's edge until the button is up, as a drag is.
    const onMove = (moved: MouseEvent) => computerScreens.send(installId, { t: 'move', ...pointOn(element, moved) });
    const onUp = (up: MouseEvent) => {
      if (up.button !== event.button) return;
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      computerScreens.send(installId, { t: 'up', ...pointOn(element, up), button, count });
    };
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
  };

  if (!size) return null;
  const ratio = size.w / size.h;
  return (
    <div className="absolute inset-0 flex items-center justify-center [container-type:size]">
      <div
        ref={surface}
        tabIndex={-1}
        role="application"
        aria-label={`${name}’s screen`}
        data-testid="computer-picture"
        data-has-keys={focused && inUse}
        className={cn('relative outline-none', !inUse && 'opacity-50', focused && inUse && 'outline outline-2 -outline-offset-2 outline-interactive')}
        style={{ width: `min(100cqw, calc(100cqh * ${ratio}))`, aspectRatio: ratio }}
        onFocus={event => { noteFocusBefore(event.relatedTarget); setFocused(true); }}
        onBlur={() => setFocused(false)}
        onMouseDown={onMouseDown}
        onMouseMove={event => { if (focused && inUse && event.buttons === 0) computerScreens.send(installId, { t: 'move', ...pointOn(event.currentTarget, event) }); }}
        onContextMenu={event => event.preventDefault()}
      >
        {!live && <canvas ref={copy} className="block h-full w-full" />}
      </div>
    </div>
  );
}

/** What stands over the picture, or in place of one: connecting, set up, offline or stopped. */
function ScreenMessage({ installId, name, phase }: { installId: string; name: string; phase: ComputerPhase }) {
  if (phase.kind === 'live' || phase.kind === 'used' || phase.kind === 'idle') return null;
  if (phase.kind === 'opening') {
    return <Centered><p role="status" className="flex items-center gap-2 rounded-lg bg-surface-primary px-3 py-2 text-[13px] text-text-secondary shadow-md">
      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />Connecting to {name}…</p></Centered>;
  }
  if (phase.kind === 'setup') return <Centered><SetupCard name={name} phase={phase} /></Centered>;
  const { title, message, retry } = phase.kind === 'offline' ? { title: `${name} is offline`, message: 'Its screen opens here by itself when it’s back.', retry: false } : phase;
  return (
    <Centered>
      <div role="status" className="w-full max-w-[356px] rounded-2xl border border-border-primary bg-surface-primary p-5 shadow-md">
        <h2 className="text-[15px] font-semibold text-text-primary">{title}</h2>
        <p className="mt-1 text-[13px] text-text-secondary">{message}</p>
        {retry && <Button size="sm" className="mt-3" onClick={() => computerScreens.retry(installId)}>Open again</Button>}
      </div>
    </Centered>
  );
}

const Centered = ({ children }: { children: ReactNode }) => <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-5 [&>*]:pointer-events-auto">{children}</div>;

function SetupCard({ name, phase: { need, permissions } }: { name: string; phase: Extract<ComputerPhase, { kind: 'setup' }> }) {
  const steps = [
    { title: 'Full access', detail: 'It lets this computer use it, not only look.', done: need !== 'access' },
    ...(need === 'yours' ? [{ title: 'This is my computer', detail: 'In Settings › Remote Access › Computers there, expand this computer and turn it on. Not listed? Link the two again there.', done: false }] : []),
    ...(need === 'switch' ? [{ title: 'Use this Mac from your other computers', detail: 'In Settings › Advanced there.', done: false }] : []),
    { title: 'Screen Recording', detail: 'So Pane can show the screen.', done: permissions?.screenRecording === true },
    { title: 'Accessibility', detail: 'So your pointer and keys work there.', done: permissions?.accessibility === true },
  ];
  return (
    <div data-testid="computer-setup" className="w-full max-w-[356px] rounded-2xl border border-border-primary bg-surface-primary p-5 shadow-md">
      <h2 className="text-[15px] font-semibold text-text-primary">Set up {name} once</h2>
      <p className="mt-1 text-[13px] text-text-secondary">Do this at that Mac. The screen opens here by itself when it’s done.</p>
      <ul className="mt-3">
        {steps.map(step => (
          <li key={step.title} className="flex items-center gap-3 border-t border-border-secondary py-2.5 last:pb-0">
            {step.done
              ? <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-status-success" role="img" aria-label="Done" />
              : <Circle className="h-4 w-4 flex-shrink-0 text-text-tertiary" role="img" aria-label="To do" />}
            <span className="min-w-0 text-[13px] leading-tight">
              <span className="block font-semibold text-text-primary">{step.title}</span>
              <span className="mt-0.5 block text-text-secondary">{step.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function KeyNote({ installId, name }: { installId: string; name: string }) {
  const note = useKeyNote();
  const live = useComputerScreens(state => state.keys === installId);
  if (note?.installId !== installId || !live) return null;
  return (
    <p role="status" data-testid="computer-key-note" className="absolute left-1/2 top-2.5 z-10 w-max max-w-[calc(100%-20px)] -translate-x-1/2 rounded-xl border border-border-primary bg-surface-primary px-3 py-2 text-[13px] text-text-primary shadow-lg">
      <Kbd>{formatKeyDisplay(note.keys)}</Kbd> went to <strong className="font-semibold">{name}</strong>. For Pane’s, hold <Kbd>esc</Kbd> first.
    </p>
  );
}
