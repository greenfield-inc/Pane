import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, type LucideIcon } from 'lucide-react';
import { runNotify, useNotifyStore } from '../../stores/notifyStore';
import { usePausableDismiss } from '../../hooks/usePausableDismiss';
import { cn } from '../../utils/cn';
import { CloseButton } from '../notify/NotifyCard';
import { cardTitle, isHealthCard, KIND_ICON, reviewHealthCard, type HealthNotifyItem } from './healthCardActions';
import { useLocalHealthSnapshot } from './useMachineHealth';

/** At most this many popups stack in the corner; the rest wait in Approvals. */
const MAX_SHOWN = 3;
/** How long a busy toast shows, paused while hovered or focused. */
const TOAST_MS = 5000;
/** The fade at its end. */
const FADE_MS = 300;
/** After a busy toast, nothing more is said about that machine for this long. */
const QUIET_MS = 60 * 60 * 1000;

/** Per machine id: until when its busy toasts stay quiet. Kept for this window's life only. */
const quietUntil = new Map<string, number>();
/** Warning cards already toasted (or passed over in a quiet hour), so a card says its piece at most once. */
const toastedCards = new Set<string>();

interface BusyToast { key: string; machineId: string; text: string; icon: LucideIcon }

/**
 * Inside the Pane window, a critical machine health card shows as a red popup in the bottom-left
 * corner that never takes focus and stays until dismissed or resolved. Anything less is a short
 * toast there instead: this machine turning busy (memory pressure) or a warning card arriving says
 * "<machine> is busy" or the card's title for 5 seconds, then that machine stays quiet for an hour.
 * Either way a card keeps waiting in Approvals, with every choice.
 */
export function HealthCardPopups({ suppressed }: { suppressed: boolean }) {
  const snapshot = useNotifyStore(state => state.snapshot);
  // Dismissed or snoozed cards are in `hidden`, as on Notify's strip.
  const hidden = new Set(snapshot?.hidden);
  const waiting = (snapshot?.items ?? [])
    .filter((item): item is HealthNotifyItem => isHealthCard(item) && item.state === 'waiting' && !item.unreachable && !item.dismissedAt && !hidden.has(item.id));
  const cards = waiting.filter(item => item.machineHealth.level === 'critical')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_SHOWN);
  const toast = useBusyToast(waiting.filter(item => item.machineHealth.level !== 'critical'), suppressed);
  if (suppressed || (cards.length === 0 && !toast.current)) return null;
  // One column with the toast on top, so the two never overlap and the toast leaving moves no card.
  return (
    <div className="fixed bottom-4 left-4 z-fixed flex w-[360px] max-w-[calc(100vw-2rem)] flex-col-reverse items-start gap-2 pointer-events-none *:pointer-events-auto" data-testid="health-popups">
      {cards.map(card => <HealthPopup key={card.id} card={card} />)}
      {toast.current && <BusyToastView key={toast.current.key} toast={toast.current} onDone={toast.clear} />}
    </div>
  );
}

/**
 * The toast to show now: this machine turning busy, or a new warning card, unless its machine is in a quiet hour.
 * Nothing is chosen while the window hides toasts (`suppressed`); on reopening, only what still applies shows.
 */
function useBusyToast(warnings: HealthNotifyItem[], suppressed: boolean) {
  const local = useLocalHealthSnapshot();
  const [current, setCurrent] = useState<BusyToast | null>(null);
  // Set the moment a toast is chosen, so two arrivals in one pass never both show.
  const showing = useRef(false);
  const clear = useCallback(() => { showing.current = false; setCurrent(null); }, []);
  // One toast at a time: whatever arrives meanwhile waits for it to go, so no machine starts a quiet hour unseen.
  /** Whether `machineId` may speak now; true means it was handled (shown, or passed over in its quiet hour). */
  const say = useCallback((next: BusyToast): boolean => {
    if (suppressed || showing.current) return false;
    const now = Date.now();
    if ((quietUntil.get(next.machineId) ?? 0) > now) return true;
    quietUntil.set(next.machineId, now + QUIET_MS);
    showing.current = true;
    setCurrent(next);
    return true;
  }, [suppressed]);

  // A toast covered mid-show is dropped rather than shown late, when it may no longer apply.
  useEffect(() => { if (suppressed) clear(); }, [suppressed, clear]);

  // A machine "becomes" busy when its memory level leaves ok; staying busy says nothing more.
  const busy = local ? local.memory.level !== 'ok' : false;
  const hostname = local?.hostname;
  const busySpellHandled = useRef(false);
  useEffect(() => {
    if (!busy) busySpellHandled.current = false;
    if (!busy || !hostname || busySpellHandled.current) return;
    busySpellHandled.current = say({ key: `busy:${Date.now()}`, machineId: 'local', text: `${hostname} is busy`, icon: AlertTriangle });
  }, [busy, hostname, say, current]);

  // Runs after every render with the store's waiting cards; each card says its piece once.
  useEffect(() => {
    for (const item of warnings) {
      if (toastedCards.has(item.id)) continue;
      if (!say({ key: item.id, machineId: item.machineId ?? 'local', text: cardTitle(item), icon: KIND_ICON[item.machineHealth.kind] })) return;
      toastedCards.add(item.id);
    }
  }, [warnings, say, current]);

  return { current, clear };
}

/** One amber line with its icon (a warning triangle for busy, the card's own otherwise); clicking it opens that machine's Resources. */
function BusyToastView({ toast, onDone }: { toast: BusyToast; onDone: () => void }) {
  const [fading, setFading] = useState(false);
  const fade = useCallback(() => setFading(true), []);
  useEffect(() => {
    if (!fading) return;
    const timer = window.setTimeout(onDone, FADE_MS);
    return () => window.clearTimeout(timer);
  }, [fading, onDone]);
  const pause = usePausableDismiss(fade, TOAST_MS);
  return (
    <div role="status" className={cn('max-w-full transition-opacity duration-300', fading ? 'opacity-0' : 'opacity-100')}>
      <button
        type="button"
        {...pause}
        onClick={() => { onDone(); void reviewHealthCard({ machineId: toast.machineId }); }}
        data-testid="health-busy-toast"
        className="flex max-w-full items-center gap-2.5 rounded-md border border-status-warning/40 bg-surface-primary px-3 py-2 text-left text-[13px] font-medium text-status-warning shadow-dropdown hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-interactive"
      >
        <toast.icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{toast.text}</span>
      </button>
    </div>
  );
}

function HealthPopup({ card }: { card: HealthNotifyItem }) {
  const Icon = KIND_ICON[card.machineHealth.kind];
  return (
    <div
      role="alert"
      aria-label={cardTitle(card)}
      data-testid="health-popup"
      data-level={card.machineHealth.level}
      // The opaque surface under the tint keeps text readable over whatever the corner covers.
      className="w-full overflow-hidden rounded-[18px] bg-surface-primary shadow-modal ring-1 ring-status-error/40"
    >
      <div className="flex gap-3 bg-status-error/10 p-3.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-status-error/15 text-status-error">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 pt-1 text-[14px] font-semibold leading-snug text-status-error-on-tint">{cardTitle(card)}</div>
            <CloseButton item={card} onCommand={runNotify} />
          </div>
          {card.context && <p className="mt-1 line-clamp-4 text-[13px] leading-snug text-text-secondary">{card.context}</p>}
          <div className="mt-2.5 flex">
            <button
              type="button"
              onClick={() => void reviewHealthCard(card)}
              className="h-[30px] rounded-[10px] bg-surface-tertiary px-3 text-[12.5px] font-medium text-text-primary hover:bg-surface-hover"
            >
              Open Resources
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
