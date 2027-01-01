import { useEffect, useState } from 'react';
import type { LoopSchedulePreview } from '../../../../shared/types/loop';
import { triggerScheduleError } from '../../../../shared/types/sessionTrigger';
import { WEEKDAYS, repeatLabel, type LoopRepeat, type LoopSchedule } from '../../../../shared/utils/loopSchedule';
import { sessionWhenExact } from '../../../../shared/utils/sessionWhen';
import { API } from '../../utils/api';
import { cn } from '../../utils/cn';
import { Input } from '../ui/Input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';

/** No cron anywhere: a schedule only the command line can make (Custom) keeps its words and stays as it is. */
const REPEATS: readonly LoopRepeat[] = ['hourly', 'daily', 'weekdays', 'weekly', 'monthly'];
const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, index) => String(index + 1));
const PREVIEW_DEBOUNCE_MS = 250;

/** The cron's meaning from the host, asked again a moment after it changes. */
export function useSchedulePreview(cron: string): LoopSchedulePreview | null {
  const [preview, setPreview] = useState<LoopSchedulePreview | null>(null);
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const response = await API.orchestrationSessions.previewSchedule(cron.trim()).catch(() => null);
      if (cancelled) return;
      if (response?.success && response.data) setPreview(response.data);
      else setPreview({ ok: false, error: response?.error ?? 'Could not read this schedule.' });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cron]);
  return preview;
}

/**
 * Repeat and At side by side, then the next two runs in words. `customText` is the schedule in words of a
 * trigger set on the command line with a cron the menu can't show; it stays until another repeat is picked.
 */
export function RepeatPicker({ schedule, preview, customText, onChange }: {
  schedule: LoopSchedule; preview: LoopSchedulePreview | null; customText?: string; onChange: (schedule: LoopSchedule) => void;
}) {
  const time = `${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute).padStart(2, '0')}`;
  const update = (fields: Partial<LoopSchedule>) => onChange({ ...schedule, ...fields });
  const custom = schedule.repeat === 'custom';
  const now = Date.now();
  /** The minutes as typed, so the box can be cleared; leaving it shows the last whole number again. */
  const [typedMinute, setTypedMinute] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[1fr_9rem] gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="text-label font-medium text-text-primary" id="trigger-repeat-label">Repeat</p>
          <Select value={schedule.repeat} onValueChange={value => { const repeat = REPEATS.find(candidate => candidate === value); if (repeat) update({ repeat }); }}>
            <SelectTrigger aria-labelledby="trigger-repeat-label" className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              {custom && <SelectItem value="custom">{customText ?? 'As set'}</SelectItem>}
              {REPEATS.map(repeat => <SelectItem key={repeat} value={repeat}>{repeatLabel(repeat, schedule)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {!custom && (
          <div className="flex flex-col gap-1.5">
            <label className="text-label font-medium text-text-primary" htmlFor="trigger-time">{schedule.repeat === 'hourly' ? 'Minutes past' : 'At'}</label>
            {schedule.repeat === 'hourly' ? (
              <Input id="trigger-time" type="number" min={0} max={59} value={typedMinute ?? schedule.minute} className="h-9 text-sm" onBlur={() => setTypedMinute(null)}
                onChange={event => { setTypedMinute(event.target.value); const minute = event.target.valueAsNumber; if (Number.isInteger(minute) && minute >= 0 && minute <= 59) update({ minute }); }} />
            ) : (
              // A cleared field keeps the last time.
              <Input id="trigger-time" type="time" value={time} className="h-9 text-sm"
                onChange={event => { if (!event.target.value) return; const [hour, minute] = event.target.value.split(':').map(Number); update({ hour, minute }); }} />
            )}
          </div>
        )}
      </div>

      {schedule.repeat === 'weekly' && (
        <div role="group" aria-label="On these days" className="flex gap-1">
          {WEEKDAYS.map(({ day, short, name }) => {
            const on = schedule.weekdays.includes(day);
            return (
              <button key={day} type="button" aria-label={name} aria-pressed={on} title={name}
                // A weekly trigger keeps at least one day.
                onClick={() => {
                  if (on && schedule.weekdays.length === 1) return;
                  update({ weekdays: (on ? schedule.weekdays.filter(other => other !== day) : [...schedule.weekdays, day]).sort((a, b) => a - b) });
                }}
                className={cn(
                  'h-8 w-8 rounded-full text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle',
                  on ? 'bg-interactive text-text-on-interactive' : 'bg-surface-secondary text-text-secondary hover:bg-surface-hover hover:text-text-primary',
                )}>
                {short[0]}
              </button>
            );
          })}
        </div>
      )}

      {schedule.repeat === 'monthly' && (
        <div className="flex items-center gap-2 text-sm text-text-secondary">
          <span id="trigger-day-label">On day</span>
          <Select value={String(schedule.dayOfMonth)} onValueChange={value => update({ dayOfMonth: Number(value) })}>
            <SelectTrigger aria-labelledby="trigger-day-label" className="h-9 w-24"><SelectValue /></SelectTrigger>
            <SelectContent>{DAYS_OF_MONTH.map(day => <SelectItem key={day} value={day}>{day}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}

      {/* One line of fixed height, so the dialog does not jump as the preview answers. */}
      <p className="min-h-5 text-sm text-text-secondary" aria-live="polite" data-testid="trigger-schedule-preview">
        {preview?.ok === false && <span className="text-status-error">{triggerScheduleError(preview.error)}</span>}
        {preview?.ok === true && preview.nextRunsAtMs.length > 0 && (
          `Next ${sessionWhenExact(preview.nextRunsAtMs[0], now)}${preview.nextRunsAtMs[1] ? `, then ${sessionWhenExact(preview.nextRunsAtMs[1], now)}` : ''}`
        )}
      </p>
    </div>
  );
}
