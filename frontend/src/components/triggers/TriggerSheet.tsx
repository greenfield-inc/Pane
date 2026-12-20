import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { TRIGGER_NAME_MAX_LENGTH, agentCompacts, agentCompactsWithMessage, triggerFailed, type SessionTrigger } from '../../../../shared/types/sessionTrigger';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { cronFromSchedule, scheduleFromCron } from '../../../../shared/utils/loopSchedule';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { cn } from '../../utils/cn';
import { formatRunTime } from '../loops/loopRunView';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { Textarea } from '../ui/Textarea';
import { Toggle } from '../ui/Toggle';
import { RepeatPicker, useSchedulePreview } from './RepeatPicker';
import { TriggerNext } from './TriggerMark';
import { RUN_CLASS, deleteTrigger, runTrigger, saveTrigger, setTriggerOn, useTriggerSheet } from './triggerView';

/** A Session's trigger, shown or edited, or a new one; docked to the window's right edge. */
export function TriggerSheet() {
  const request = useTriggerSheet(state => state.request);
  const { open, close } = useTriggerSheet.getState();
  const session = useOrchestrationSessionStore(state => state.sessions.find(item => item.id === request?.sessionId));
  const trigger = session?.triggers?.find(item => item.id === request?.triggerId);
  // Deleted here or on another device while open.
  const gone = request !== null && (!session || (request.triggerId !== null && !trigger));
  useEffect(() => { if (gone) close(); }, [gone, close]);
  return (
    <Modal isOpen={request !== null && !gone} onClose={close} placement="right" showCloseButton={false}>
      {request && session && !gone && (trigger && !request.editing
        ? <TriggerView key={trigger.id} session={session} trigger={trigger} onEdit={() => open({ ...request, editing: true })} onClose={close} />
        : <TriggerForm key={request.triggerId ?? 'new'} session={session} trigger={trigger} onDone={() => trigger ? open({ ...request, editing: false }) : close()} onClose={close} />)}
    </Modal>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-label font-medium text-text-primary">{label}</h3>
      {children}
    </section>
  );
}

function TriggerView({ session, trigger, onEdit, onClose }: { session: OrchestrationSessionSummary; trigger: SessionTrigger; onEdit: () => void; onClose: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const failed = triggerFailed(trigger);
  return (
    <>
      <ModalHeader title={trigger.name} description={`Trigger in ${session.name}`} onClose={onClose} />
      <ModalBody className="flex flex-col gap-5" data-testid="trigger-view">
        {failed && (
          <Note>Did not run {formatRunTime(Date.parse(trigger.runs[0].at), true)}. {trigger.runs[0].detail}</Note>
        )}
        <Section label="Prompt">
          <p className="select-text whitespace-pre-wrap break-words rounded-md bg-surface-secondary px-3 py-2 text-sm text-text-primary">{trigger.prompt}</p>
        </Section>
        <Section label="Repeat">
          <p className="text-sm text-text-primary">{trigger.scheduleText}</p>
          <TriggerNext trigger={trigger} now={now} className="text-sm" />
        </Section>
        <Section label="Compact the conversation first">
          <p className="text-sm text-text-primary">{trigger.compact ? 'On' : 'Off'}</p>
          {trigger.compact && agentCompactsWithMessage(session.agent) && (
            <p className="select-text whitespace-pre-wrap break-words text-sm text-text-secondary">{trigger.compactMessage ?? 'No compaction message'}</p>
          )}
        </Section>
        <LastRuns trigger={trigger} />
        {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      </ModalBody>
      <ModalFooter className="needs-full-access">
        <Button size="sm" variant="ghost" disabled={trigger.waiting !== undefined} onClick={() => void runTrigger(session.id, trigger.id).then(setError)}>{failed ? 'Run again' : 'Run now'}</Button>
        <Button size="sm" variant="ghost" onClick={() => void setTriggerOn(session.id, trigger, !trigger.enabled).then(setError)}>{trigger.enabled ? 'Pause' : 'Resume'}</Button>
        <Button size="sm" onClick={onEdit}>Edit</Button>
      </ModalFooter>
    </>
  );
}

function LastRuns({ trigger }: { trigger: SessionTrigger }) {
  return (
    <Section label="Last runs">
      {trigger.runs.length === 0 ? <p className="text-sm text-text-tertiary">No runs yet</p> : (
        <ul className="flex flex-col gap-1.5 text-xs">
          {trigger.runs.map(run => (
            <li key={`${run.at}-${run.status}`} className="grid grid-cols-[0.5rem_7.5rem_3.25rem_1fr] items-baseline gap-x-2">
              <span className={cn('h-2 w-2 rounded-full', RUN_CLASS[run.status])} aria-hidden="true" />
              <span className="tabular-nums text-text-primary">{formatRunTime(Date.parse(run.at), true)}</span>
              <span className="text-text-secondary">{run.status}</span>
              <span className="text-text-secondary">{run.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div role="note" className="flex gap-2 rounded-md border border-status-warning/30 bg-status-warning/10 px-3 py-2 text-xs text-text-primary">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-status-warning" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

function TriggerForm({ session, trigger, onDone, onClose }: { session: OrchestrationSessionSummary; trigger: SessionTrigger | undefined; onDone: () => void; onClose: () => void }) {
  const [name, setName] = useState(trigger?.name ?? '');
  const [prompt, setPrompt] = useState(trigger?.prompt ?? '');
  const [schedule, setSchedule] = useState(() => scheduleFromCron(trigger?.cron ?? '0 9 * * 1-5'));
  const [compact, setCompact] = useState(trigger?.compact === true);
  const [compactMessage, setCompactMessage] = useState(trigger?.compactMessage ?? '');
  const [enabled, setEnabled] = useState(trigger?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const cron = cronFromSchedule(schedule);
  const preview = useSchedulePreview(cron);
  const canCompact = agentCompacts(session.agent);
  const missing = !name.trim() ? 'Add a name.' : !prompt.trim() ? 'Add the prompt to send each run.' : null;

  const run = async (action: Promise<string | null>, done: () => void) => {
    setBusy(true);
    const failure = await action;
    setBusy(false);
    setError(failure);
    if (!failure) done();
  };
  const save = () => run(saveTrigger(session.id, {
    ...(trigger && { id: trigger.id }),
    name, prompt, cron, enabled,
    compact: compact && canCompact,
    ...(compactMessage.trim() && { compactMessage }),
  }), onDone);

  return (
    <>
      <ModalHeader title={trigger ? 'Edit Trigger' : 'New Trigger'} description={`In ${session.name}`} onClose={onClose} />
      <ModalBody className="flex flex-col gap-4">
        <Input label="Name" value={name} onChange={event => setName(event.target.value)} placeholder="morning-brief" maxLength={TRIGGER_NAME_MAX_LENGTH} fullWidth autoFocus />
        <Textarea
          label="Prompt"
          value={prompt}
          onChange={event => setPrompt(event.target.value)}
          helperText="Sent to this Session's agent as a message each run, the way you would type it."
          rows={4}
          className="text-sm"
          fullWidth
        />
        <RepeatPicker schedule={schedule} preview={preview} onChange={setSchedule} />
        {canCompact && (
          <div className="flex flex-col gap-3 rounded-md border border-border-primary px-3 py-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-text-primary">Compact the conversation first</p>
                <p className="mt-0.5 text-xs text-text-secondary">Sends /compact and waits for it before the prompt, so each run starts from a summary instead of the whole history.</p>
              </div>
              <Toggle checked={compact} onChange={setCompact} className="flex-shrink-0" aria-label="Compact the conversation first" />
            </div>
            {compact && agentCompactsWithMessage(session.agent) && (
              <Textarea
                label="Compaction message (optional)"
                value={compactMessage}
                onChange={event => setCompactMessage(event.target.value)}
                placeholder="Keep the open decisions and this week's numbers"
                rows={2}
                className="text-sm"
                fullWidth
              />
            )}
          </div>
        )}
        {trigger && (
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-text-primary">On</p>
            <Toggle checked={enabled} onChange={setEnabled} aria-label="On" />
          </div>
        )}
        {trigger && <LastRuns trigger={trigger} />}
        <Note>Runs in this Session's agent, with its own permissions: anything it asks becomes a card. At most once an hour.</Note>
        {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      </ModalBody>
      <ModalFooter className="justify-between">
        {trigger && confirmingDelete ? (
          <div className="flex items-center gap-2">
            <span className="text-sm text-text-secondary">Delete this trigger and its run history?</span>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void run(deleteTrigger(session.id, trigger.id), onClose)}>Delete</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(false)}>Keep</Button>
          </div>
        ) : trigger ? (
          <Button size="sm" variant="secondary" className="text-status-error" onClick={() => setConfirmingDelete(true)}>Delete trigger</Button>
        ) : <span />}
        {!confirmingDelete && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
            <Button size="sm" disabled={busy || missing !== null || preview?.ok !== true} title={missing ?? undefined} onClick={() => void save()}>{trigger ? 'Save' : 'Add trigger'}</Button>
          </div>
        )}
      </ModalFooter>
    </>
  );
}
