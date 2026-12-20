import { useEffect, useState } from 'react';
import type { LoopSchedulePreview } from '../../../../shared/types/loop';
import { triggerScheduleError } from '../../../../shared/types/sessionTrigger';
import { WEEKDAYS, cronFromSchedule, describeSchedule, repeatLabel, type LoopRepeat, type LoopSchedule } from '../../../../shared/utils/loopSchedule';
import { API } from '../../utils/api';
import { cn } from '../../utils/cn';
import { Input } from '../ui/Input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { formatRunTime } from '../loops/loopRunView';

const REPEATS: readonly LoopRepeat[] = ['hourly', 'daily', 'weekdays', 'weekly', 'monthly', 'custom'];
const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, index) => String(index + 1));
const PREVIEW_DEBOUNCE_MS = 250;

/** The cron's meaning from the host, asked again a moment after typing stops. */
export function useSchedulePreview(cron: string): LoopSchedulePreview | null {
  const [preview, setPreview] = useState<LoopSchedulePreview | null>(null);
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const response = await API.loops.preview(cron.trim()).catch(() => null);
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

/** The Loops sheet's Repeat picker (LoopDrawer.tsx, left as it is), for triggers. */
export function RepeatPicker({ schedule, preview, onChange }: { schedule: LoopSchedule; preview: LoopSchedulePreview | null; onChange: (schedule: LoopSchedule) => void }) {
  const cron = cronFromSchedule(schedule);
  const summary = describeSchedule(schedule);
  const time = `${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute).padStart(2, '0')}`;
  const updateSchedule = (fields: Partial<LoopSchedule>) => onChange({ ...schedule, ...fields });
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-[4rem_1fr] items-center gap-x-3 gap-y-2">
        <p className="text-label font-medium text-text-primary" id="trigger-repeat-label">Repeat</p>
        <Select
          value={schedule.repeat}
          onValueChange={value => {
            const repeat = REPEATS.find(candidate => candidate === value);
            if (!repeat) return;
            // Custom cron starts from the schedule the picker showed.
            updateSchedule(repeat === 'custom' ? { repeat, cron } : { repeat });
          }}
        >
          <SelectTrigger aria-labelledby="trigger-repeat-label"><SelectValue /></SelectTrigger>
          <SelectContent>
            {REPEATS.map(repeat => <SelectItem key={repeat} value={repeat}>{repeatLabel(repeat, schedule)}</SelectItem>)}
          </SelectContent>
        </Select>

        {schedule.repeat === 'weekly' && (
          <>
            <p className="text-label font-medium text-text-primary" id="trigger-weekdays-label">On</p>
            <div role="group" aria-labelledby="trigger-weekdays-label" className="flex gap-1">
              {WEEKDAYS.map(({ day, short, name }) => {
                const on = schedule.weekdays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-label={name}
                    aria-pressed={on}
                    title={name}
                    // A weekly loop keeps at least one day.
                    onClick={() => {
                      if (on && schedule.weekdays.length === 1) return;
                      const weekdays = on ? schedule.weekdays.filter(other => other !== day) : [...schedule.weekdays, day];
                      updateSchedule({ weekdays: weekdays.sort((a, b) => a - b) });
                    }}
                    className={cn(
                      'h-8 w-8 rounded-full text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle',
                      on ? 'bg-interactive text-text-on-interactive' : 'bg-surface-secondary text-text-secondary hover:bg-surface-hover hover:text-text-primary',
                    )}
                  >
                    {short[0]}
                  </button>
                );
              })}
            </div>
          </>
        )}

        {schedule.repeat === 'monthly' && (
          <>
            <p className="text-label font-medium text-text-primary" id="trigger-day-label">On day</p>
            <Select value={String(schedule.dayOfMonth)} onValueChange={value => updateSchedule({ dayOfMonth: Number(value) })}>
              <SelectTrigger aria-labelledby="trigger-day-label" className="w-24"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DAYS_OF_MONTH.map(day => <SelectItem key={day} value={day}>{day}</SelectItem>)}
              </SelectContent>
            </Select>
          </>
        )}

        {schedule.repeat === 'hourly' && (
          <>
            <label className="text-label font-medium text-text-primary" htmlFor="trigger-minute">At</label>
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              <Input
                id="trigger-minute"
                type="number"
                min={0}
                max={59}
                value={schedule.minute}
                onChange={event => {
                  const minute = event.target.valueAsNumber;
                  if (Number.isInteger(minute) && minute >= 0 && minute <= 59) updateSchedule({ minute });
                }}
                className="w-20 text-sm"
              />
              minutes past each hour
            </div>
          </>
        )}

        {schedule.repeat !== 'hourly' && schedule.repeat !== 'custom' && (
          <>
            <label className="text-label font-medium text-text-primary" htmlFor="trigger-time">At</label>
            <Input
              id="trigger-time"
              type="time"
              value={time}
              onChange={event => {
                const [hour, minute] = event.target.value.split(':').map(Number);
                // A cleared field keeps the last time.
                if (event.target.value) updateSchedule({ hour, minute });
              }}
              className="w-32 text-sm"
            />
          </>
        )}

        {schedule.repeat === 'custom' && (
          <>
            <label className="text-label font-medium text-text-primary" htmlFor="trigger-cron">Cron</label>
            <Input
              id="trigger-cron"
              value={schedule.cron}
              onChange={event => updateSchedule({ cron: event.target.value })}
              placeholder="0 3 * * *"
              className="font-mono text-sm"
              spellCheck={false}
              fullWidth
            />
          </>
        )}
      </div>
      {/* One fixed-height block, so the form does not jump as the preview answers. */}
      <div className="min-h-[3.75rem] text-xs" aria-live="polite" data-testid="trigger-schedule-preview">
        {preview?.ok === false && <p className="text-status-error">{triggerScheduleError(preview.error)}</p>}
        {preview?.ok === true && (
          <>
            <p className="text-sm font-medium text-interactive">{summary ?? preview.scheduleText}</p>
            <p className="text-text-secondary">Next runs: {preview.nextRunsAtMs.map(ms => formatRunTime(ms, true)).join(' · ')}</p>
            {schedule.repeat !== 'custom' && <p className="text-text-secondary">cron: <span className="font-mono">{cron}</span></p>}
          </>
        )}
      </div>
    </div>
  );
}
