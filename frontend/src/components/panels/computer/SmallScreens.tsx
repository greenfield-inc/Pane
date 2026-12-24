import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { X } from 'lucide-react';
import { LOCAL_MACHINE_ID } from '../../../../../shared/types/machineConnections';
import { getActiveRemoteHostId } from '../../../../../shared/types/remoteDaemon';
import { panelApi } from '../../../services/panelApi';
import { useAllMachinesStore } from '../../../stores/allMachinesStore';
import { computerScreens, useComputerScreens, type ComputerScreen, type MinimizedScreen } from '../../../stores/computerScreens';
import { useConfigStore } from '../../../stores/configStore';
import { showActionError } from '../../../stores/errorStore';
import { cn } from '../../../utils/cn';
import { openHere, openOnMachine } from '../../../utils/machineRowActions';
import { MachineMark } from '../../machines/MachineMark';

const WIDTH = 280;
const EDGE = 8;

/** Each minimized computer's small live picture, over every Session. One steps aside while a tab shows that computer. */
export function SmallScreens() {
  const minimized = useComputerScreens(state => state.minimized);
  const screens = useComputerScreens(state => state.screens);
  return <>{Object.entries(minimized).map(([installId, from], index) => {
    const screen = screens[installId];
    return screen && !screen.live && <SmallScreen key={installId} installId={installId} from={from} screen={screen} index={index} />;
  })}</>;
}

const activeHost = () => getActiveRemoteHostId(useConfigStore.getState().config?.remoteDaemon) ?? LOCAL_MACHINE_ID;

/** Goes back to the tab's Session, which puts the tab where it was. */
function reopen(installId: string): void {
  const from = computerScreens.restore(installId);
  if (!from) return;
  const target = { kind: 'session' as const, ...from.session };
  if (from.hostId === activeHost()) openHere(target);
  else void openOnMachine(from.hostId, target);
}

async function close({ panel, hostId }: MinimizedScreen): Promise<void> {
  computerScreens.closed(panel.id);
  // A tab in a Session on a computer Pane isn't on now stays there, disconnected.
  if (hostId !== activeHost()) return;
  try {
    await panelApi.deletePanel(panel.id);
  } catch (error) {
    showActionError('Could not close the tab', error);
  }
}

function SmallScreen({ installId, from, screen, index }: { installId: string; from: MinimizedScreen; screen: ComputerScreen; index: number }) {
  const machineId = useComputerScreens(state => state.machines.find(machine => machine.installId === installId)?.id);
  const entry = useAllMachinesStore(state => state.entries.find(machine => machine.id === machineId));
  const picture = useRef<HTMLButtonElement>(null);
  const height = screen.size ? WIDTH * screen.size.h / screen.size.w : WIDTH * 10 / 16;
  const inside = (at: { x: number; y: number }) => ({
    x: Math.max(EDGE, Math.min(at.x, window.innerWidth - WIDTH - EDGE)),
    y: Math.max(EDGE, Math.min(at.y, window.innerHeight - height - EDGE)),
  });
  // Above a chat's message box, at the right.
  const [at, setAt] = useState(() => inside({ x: window.innerWidth - WIDTH - 24 - index * 24, y: window.innerHeight - height - 168 - index * 24 }));
  const dragged = useRef(false);
  const [, setWindowSize] = useState(0);
  useEffect(() => {
    const onResize = () => setWindowSize(size => size + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useLayoutEffect(() => {
    const canvas = computerScreens.canvas(installId);
    const element = picture.current;
    if (!canvas || !element) return;
    element.append(canvas);
    return () => { if (canvas.parentElement === element) canvas.remove(); };
  }, [installId]);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const element = event.currentTarget;
    const start = { x: event.clientX - shown.x, y: event.clientY - shown.y };
    const from = { x: event.clientX, y: event.clientY };
    dragged.current = false;
    element.setPointerCapture(event.pointerId);
    element.onpointermove = move => {
      if (Math.hypot(move.clientX - from.x, move.clientY - from.y) > 4) dragged.current = true;
      if (dragged.current) setAt(inside({ x: move.clientX - start.x, y: move.clientY - start.y }));
    };
    element.onlostpointercapture = () => { element.onpointermove = null; };
  };

  const shown = inside(at);
  const playing = screen.phase.kind === 'live';
  return (
    <div data-testid="small-screen" className="fixed overflow-hidden rounded-xl border border-border-primary bg-bg-secondary shadow-modal"
      style={{ left: shown.x, top: shown.y, width: WIDTH, height, zIndex: 'calc(var(--z-expanded) + 2)' }}>
      <button ref={picture} type="button" aria-label={`Go back to ${screen.name}’s screen`}
        className={cn('block h-full w-full cursor-default touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus', !playing && 'opacity-50')}
        onPointerDown={onPointerDown} onClick={() => { if (!dragged.current) reopen(installId); }} />
      <span className="pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%-16px)] items-center gap-1.5 rounded-md bg-surface-primary py-0.5 pl-1 pr-2 text-xs font-medium text-text-primary shadow-sm">
        {entry && <MachineMark letters={entry.letters} slot={entry.slot} size="row" />}
        <span className="truncate">{screen.name}</span>
        {!playing && <span className="flex-shrink-0 text-text-tertiary">{screen.phase.kind === 'opening' ? 'Connecting…' : 'Paused'}</span>}
      </span>
      <button type="button" aria-label={`Close ${screen.name}`} title="Close" onClick={() => { void close(from); }}
        className="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-md bg-surface-primary text-text-secondary shadow-sm hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus">
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
