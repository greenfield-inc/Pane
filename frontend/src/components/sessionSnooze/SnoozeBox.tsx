import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { MessageSquare, Moon } from 'lucide-react';
import { create } from 'zustand';
import { DEFAULT_MORNING_MINUTES, SESSION_WHEN_HINT, readSessionWhen, sessionWhenExact, sessionWhenSuggestions, type SessionWhenReading } from '../../../../shared/utils/sessionWhen';
import { useConfigStore } from '../../stores/configStore';
import { Modal } from '../ui/Modal';
import { sessionTimerCall } from '../triggers/triggerView';
import { cn } from '../../utils/cn';
import { isImeComposing } from '../../utils/ime';

/** The Session to snooze; `machineId` names its computer in All machines. */
export interface SnoozeBoxRequest { sessionId: string; sessionName: string; machineId?: string }

export const useSnoozeBox = create<{ request: SnoozeBoxRequest | null; open: (request: SnoozeBoxRequest) => void; close: () => void }>(set => ({
  request: null,
  open: request => set({ request }),
  close: () => set({ request: null }),
}));

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function clockOf(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** Days land at the morning time unless a time is typed: say so while the reading is a day. */
function landsAtMorning(typed: string, readings: SessionWhenReading[]): boolean {
  if (!typed.trim() || readings.length === 0) return false;
  if (/\d\s*(am|pm)\b|\d:\d/i.test(typed)) return false;
  return !/^In \d+ (hour|minute)/.test(readings[0].label);
}

/** The typed Snooze box, opened from a Session's menu or its H key. */
export function SnoozeBox() {
  const request = useSnoozeBox(state => state.request);
  const close = useSnoozeBox(state => state.close);
  return (
    <Modal isOpen={request !== null} onClose={close} ariaLabel="Snooze Session" showCloseButton={false} size="sm">
      {request && <SnoozeForm key={request.sessionId} request={request} onClose={close} />}
    </Modal>
  );
}

function SnoozeForm({ request, onClose }: { request: SnoozeBoxRequest; onClose: () => void }) {
  const morningMinutes = useConfigStore(state => state.config?.snoozeMorningMinutes) ?? DEFAULT_MORNING_MINUTES;
  const [typed, setTyped] = useState('');
  const [message, setMessage] = useState('');
  const [showMessage, setShowMessage] = useState(false);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const timeRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);

  // Suggestions are relative to now: keep them true while the box stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const options = useMemo(() => ({ now, zone: zone(), morningMinutes }), [now, morningMinutes]);
  const readings = useMemo(() => typed.trim() ? readSessionWhen(typed, options) : sessionWhenSuggestions(options), [typed, options]);
  const chosen = readings[Math.min(index, readings.length - 1)];

  const submit = async (reading: SessionWhenReading | undefined) => {
    if (!reading || busy) return;
    const text = message.trim();
    setBusy(true);
    setError(null);
    const failure = await sessionTimerCall(request, { action: 'snooze', request: { until: reading.at, ...(text && { message: text }) } });
    setBusy(false);
    if (failure) setError(`The Session was not snoozed. ${failure}`);
    else onClose();
  };

  const onTimeKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (readings.length === 0) return;
      setIndex(current => (current + (event.key === 'ArrowDown' ? 1 : -1) + readings.length) % readings.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      void submit(chosen);
    } else if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      setShowMessage(true);
      window.setTimeout(() => messageRef.current?.focus(), 0);
    }
  };

  const onMessageKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit(chosen);
    } else if (event.key === 'Tab' && event.shiftKey) {
      event.preventDefault();
      timeRef.current?.focus();
    }
  };

  const unreadable = typed.trim() !== '' && readings.length === 0;

  return (
    <div className="flex flex-col" data-testid="snooze-box">
      <label className="flex items-center gap-3 border-b border-border-primary px-4 py-3">
        <Moon className="h-5 w-5 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
        <input
          ref={timeRef}
          autoFocus
          value={typed}
          onChange={event => { setTyped(event.target.value); setIndex(0); setError(null); }}
          onKeyDown={onTimeKey}
          placeholder="Snooze until… tomorrow, 4h, fri 2pm"
          aria-label="Snooze until"
          aria-describedby="snooze-box-readings"
          className="min-w-0 flex-1 bg-transparent text-[16px] text-text-primary placeholder:text-text-muted focus:outline-none"
        />
      </label>
      <p className="px-4 pb-1 pt-3 text-[13px] font-medium text-text-secondary">
        {`Snooze “${request.sessionName}”`}
      </p>
      <ul id="snooze-box-readings" role="listbox" aria-label="When" className="px-2">
        {readings.map((reading, position) => (
          <li key={`${reading.label}-${reading.at}`} role="option" aria-selected={position === index}>
            <button
              type="button"
              onMouseEnter={() => setIndex(position)}
              onClick={() => void submit(reading)}
              className={cn('flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-[14px]', position === index ? 'bg-surface-selected text-text-primary' : 'text-text-secondary')}
            >
              <span className="flex-1">{reading.label}</span>
              <span className="tabular-nums text-text-tertiary">{sessionWhenExact(reading.at, now, zone())}</span>
              <span className={cn('w-4 text-text-tertiary', position !== index && 'invisible')} aria-hidden="true">↵</span>
            </button>
          </li>
        ))}
      </ul>
      {unreadable && <p className="px-5 py-2 text-[13px] text-text-tertiary" role="status">{SESSION_WHEN_HINT}</p>}
      {landsAtMorning(typed, readings) && (
        <p className="px-5 pt-1 text-[12px] text-text-tertiary">Days land at your morning time ({clockOf(morningMinutes)}, in Settings) unless you type a time.</p>
      )}
      {showMessage && (
        <div className="px-4 pt-3">
          <textarea
            ref={messageRef}
            value={message}
            onChange={event => { setMessage(event.target.value); setError(null); }}
            onKeyDown={onMessageKey}
            rows={3}
            aria-label="Message to send when it wakes"
            placeholder="Sent to the Session when it wakes (optional)"
            className="w-full resize-none rounded-md border border-border-primary bg-surface-primary px-3 py-2 text-[14px] text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-interactive"
          />
        </div>
      )}
      {error && <p role="alert" className="px-5 pt-2 text-[13px] text-status-error">{error}</p>}
      <div className="mt-2 flex items-center gap-3 border-t border-border-primary px-5 py-2.5 text-[12px] text-text-tertiary">
        <span className="flex-1">Or type: 4h · 3d · fri 2pm · dec 24</span>
        {!showMessage && (
          <button type="button" onClick={() => { setShowMessage(true); window.setTimeout(() => messageRef.current?.focus(), 0); }} className="flex items-center gap-1.5 hover:text-text-primary">
            <kbd className="rounded border border-border-primary px-1 text-[11px]">tab</kbd>
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />Add a message
          </button>
        )}
      </div>
    </div>
  );
}
