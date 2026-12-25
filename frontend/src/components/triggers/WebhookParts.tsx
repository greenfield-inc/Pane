import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { WEBHOOK_SECRET_MIN_LENGTH, githubRepository, webhookProblem, type SessionWebhook, type SessionWebhookLink, type SessionWebhookStatus, type WebhookAddress, type WebhookCall } from '../../../../shared/types/sessionWebhook';
import { cn } from '../../utils/cn';
import { copyText } from '../../utils/copyText';
import { SegmentedControl } from '../settings/SettingsControls';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { ModalBody } from '../ui/Modal';
import { Fold, FoldLine, TriggerHeader } from './TriggerParts';
import { CALL_CLASS, renewWebhook, secretTooShort, typedWebhook, type TriggerOnce, type TriggerPlace, type WebhookDraft } from './triggerView';

const RESULTS = [{ id: 'failure', label: 'Failed' }, { id: 'success', label: 'Passed' }, { id: 'any', label: 'Finished' }] as const;

const QUIET = 'needs-full-access flex-shrink-0 whitespace-nowrap rounded text-[13px] text-text-secondary hover:text-text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive';
const LABEL = 'text-label font-medium text-text-primary';

/** The When box of a trigger that runs on a call from outside. `secret` is left out where the sender's own can't be typed. */
export function WebhookBox({ draft, agent, secret, readOnly, autoFocus, inputRef, onChange, onSecret, onUseTime, onKeyDown }: {
  draft: WebhookDraft; agent: string; secret?: string; readOnly: boolean; autoFocus: boolean; inputRef: Ref<HTMLInputElement>;
  onChange: (draft: WebhookDraft) => void; onSecret: (secret: string) => void; onUseTime?: () => void; onKeyDown: (event: KeyboardEvent) => void;
}) {
  const labelId = useId();
  const field = { fullWidth: true, readOnly, autoComplete: 'off', spellCheck: false, className: 'h-9 text-sm', onKeyDown } as const;
  // Nothing typed yet is not a mistake.
  const empty = draft.from === 'github' ? !draft.repository.trim() && !draft.branch.trim() : !draft.fields.trim();
  const problem = empty ? null : webhookProblem(typedWebhook(draft));
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-2" data-testid="trigger-webhook">
      <div className="flex items-baseline justify-between gap-3">
        <span id={labelId} className={LABEL}>{draft.from === 'github' ? 'When a GitHub workflow finishes' : 'When another app calls'}</span>
        {onUseTime && <button type="button" className={QUIET} onClick={onUseTime}>Use a time instead</button>}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3">
        {draft.from === 'github' ? (
          <>
            <Input {...field} ref={inputRef} autoFocus={autoFocus} label="Repository" placeholder="owner/name" value={draft.repository}
              onChange={event => onChange({ ...draft, repository: event.target.value })}
              onBlur={() => { const repository = githubRepository(draft.repository); if (repository !== draft.repository) onChange({ ...draft, repository }); }} />
            <Input {...field} label="Branch" placeholder="The default branch" value={draft.branch} onChange={event => onChange({ ...draft, branch: event.target.value })} />
            <div className="flex flex-col gap-1">
              <span className={LABEL} aria-hidden="true">When it</span>
              <SegmentedControl label="When it" columns={3} value={draft.result} options={RESULTS} disabled={readOnly} onChange={result => onChange({ ...draft, result })} />
            </div>
          </>
        ) : (
          <>
            <Input {...field} ref={inputRef} autoFocus={autoFocus} label="Fields to pass on" placeholder="type, data.status" value={draft.fields} onChange={event => onChange({ ...draft, fields: event.target.value })} />
            {secret !== undefined && <SenderSecret secret={secret} onSecret={onSecret} onKeyDown={onKeyDown} />}
          </>
        )}
      </div>
      {/* The note keeps its place under a problem, so the dialog doesn't jump. */}
      <div className="grid text-sm text-text-secondary [&>*]:col-start-1 [&>*]:row-start-1" aria-live="polite" data-testid="trigger-webhook-note">
        <p className={cn(problem && 'invisible')}>
          {draft.from === 'github' ? 'Runs at most once every 10 minutes. Calls in between join the next run.'
            : `${agent} sees only these fields, marked as text from outside. The sender must sign as standardwebhooks.com says.`}
        </p>
        {problem && <p>{problem}</p>}
      </div>
    </div>
  );
}

/** For a sender that makes its own secret. */
function SenderSecret({ secret, onSecret, onKeyDown }: { secret: string; onSecret: (secret: string) => void; onKeyDown?: (event: KeyboardEvent) => void }) {
  return (
    <Input label="The sender’s secret" type="password" autoComplete="off" className="ph-no-capture h-9 text-sm" fullWidth value={secret} onChange={event => onSecret(event.target.value)} onKeyDown={onKeyDown}
      helperText={secretTooShort(secret) ? `A secret has at least ${WEBHOOK_SECRET_MIN_LENGTH} characters.` : 'Leave it empty and Pane makes one.'} />
  );
}

/** A value to paste somewhere else, whole, with Copy. */
function CopyField({ label, value, action, autoFocus, children }: { label: string; value: string; action?: ReactNode; autoFocus?: boolean; children?: ReactNode }) {
  const labelId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  // Where copying isn't allowed, it is left selected for the keys to copy.
  const copy = () => copyText(value).then(() => setCopied(true), () => { if (box.current) window.getSelection()?.selectAllChildren(box.current); });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3"><span id={labelId} className={LABEL}>{label}</span>{action}</div>
      <div className="flex items-start gap-2">
        <div ref={box} role="textbox" aria-readonly="true" aria-labelledby={labelId} tabIndex={0}
          className="ph-no-capture min-h-9 min-w-0 flex-1 select-all break-all rounded-input border border-border-primary bg-bg-primary px-input-x py-[7px] font-mono text-[13px] leading-5 text-text-primary focus-visible:border-border-focus focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-interactive">{value}</div>
        <Button size="sm" variant="secondary" className="h-9 w-20 flex-shrink-0" autoFocus={autoFocus} disabled={!value} aria-label={`${copied ? 'Copied' : 'Copy'}: ${label}`} onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
      {children}
    </div>
  );
}

/** Where the sender calls, and why no call can come through: for now, under the address, or at all, in its place. */
function AddressField({ at, action, autoFocus }: { at: WebhookAddress | null; action?: ReactNode; autoFocus?: boolean }) {
  if (!at || at.address) {
    return (
      <CopyField label="Address" value={at?.address ?? ''} action={action} autoFocus={autoFocus}>
        {at?.unreachable && <p role="status" className="text-sm text-status-warning-on-tint">{at.unreachable}</p>}
      </CopyField>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3"><span className={LABEL}>Address</span>{action}</div>
      <p role="alert" className="text-sm text-status-error">{at.unreachable ?? 'Nothing outside can reach this computer.'}</p>
    </div>
  );
}

/** A saved webhook trigger's address, and a new one with a new secret. `status` is null until it is read. */
export function SavedAddress({ place, id, from, on, status, secret, blocked, onSecret, onLink, onTurnOn, onError }: {
  place: TriggerPlace; id: string; from: SessionWebhook['from']; on: boolean; status: SessionWebhookStatus | null; secret: string; blocked: boolean;
  onSecret: (secret: string) => void; onLink: (link: SessionWebhookLink) => void; onTurnOn: () => void; onError: (error: string | null) => void;
}) {
  // A secret already typed is asked about still, as after Expand: Save would use it.
  const [asking, setAsking] = useState(secret !== '');
  const [busy, setBusy] = useState(false);
  const renew = async () => {
    setBusy(true);
    const { saved, error } = await renewWebhook(place, id, from === 'signed' ? secret.trim() || undefined : undefined);
    setBusy(false);
    onError(error);
    if (saved) onLink(saved);
  };
  // Such as for a Session that moved here, which leaves its addresses behind.
  const none = status?.ready === false;
  return (
    <div className="flex flex-col gap-3" data-testid="trigger-address">
      {!none && <AddressField at={status} action={!asking && <button type="button" className={QUIET} disabled={!status} onClick={() => setAsking(true)}>New address and secret</button>} />}
      {(none || asking) && (
        <div className="needs-full-access flex flex-col gap-3">
          {from === 'signed' && <SenderSecret secret={secret} onSecret={onSecret} />}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm text-text-secondary">
            <p>{!none ? 'The old address stops working at once.' : on ? 'It has no address on this computer, so no call can come.' : 'It has no address on this computer. Turning it on makes one.'}</p>
            {none ? <Button size="sm" variant="secondary" disabled={blocked} onClick={onTurnOn}>{on ? 'Create address' : 'Turn on'}</Button> : (
              <div className="flex items-center gap-2">
                <Button size="sm" variant="secondary" autoFocus disabled={busy || secretTooShort(secret)} onClick={() => void renew()}>Make new</Button>
                <Button size="sm" variant="ghost" onClick={() => { setAsking(false); onSecret(''); }}>Keep</Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function CallsFold({ calls, zone }: { calls: WebhookCall[] | undefined; zone: string | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold label="Recent calls" open={open} onToggle={() => setOpen(!open)}>
      {calls?.length === 0 ? <p className="text-sm text-text-secondary">No calls yet.</p> : (
        <ul className="flex flex-col gap-1 text-sm" data-testid="trigger-calls">
          {calls?.map((call, index) => <FoldLine key={index} dot={CALL_CLASS[call.outcome]} at={call.at} zone={zone}>{call.detail}{(call.count ?? 1) > 1 && ` × ${call.count}`}</FoldLine>)}
        </ul>
      )}
    </Fold>
  );
}

/** The name of something on GitHub's page. */
const Named = ({ children }: { children: ReactNode }) => <span className="font-medium text-text-primary">{children}</span>;

/** In the form's place right after an address was made: where to paste it, and the secret, which is never shown again. */
export function ConnectWebhook({ connect: { from, name, link, paused }, expanded, onDone, onClose }: { connect: NonNullable<TriggerOnce['connect']>; expanded: boolean; onDone: () => void; onClose: () => void }) {
  const steps = from === 'github' ? [
    <>In the repository on GitHub, open <Named>Settings › Webhooks › Add webhook</Named>.</>,
    <>Paste the address into <Named>Payload URL</Named> and the secret into <Named>Secret</Named>.</>,
    <>Set <Named>Content type</Named> to <Named>application/json</Named>.</>,
    <>Choose <Named>Let me select individual events</Named>, turn off <Named>Pushes</Named> and turn on <Named>Workflow runs</Named>.</>,
    <>Press <Named>Add webhook</Named>: GitHub sends a test call, which shows up under Recent calls.</>,
  ] : [
    link.secret ? <>In the other app, paste the address where it sends webhooks, and the secret as its signing secret.</> : <>In the other app, paste the address where it sends webhooks.</>,
    <>Send a test call from there. It shows up under Recent calls.</>,
  ];
  return (
    <>
      <TriggerHeader title={from === 'github' ? 'Connect GitHub' : 'Connect the sender'} of={name} expanded={expanded} onClose={onClose} />
      <ModalBody className={cn('flex flex-col gap-4 pb-1 pt-2', expanded && 'w-full max-w-2xl')} data-testid="trigger-connect">
        <AddressField at={link} autoFocus />
        {link.secret && (
          <CopyField label="Secret" value={link.secret} autoFocus={!link.address}>
            <p className="text-sm text-text-secondary">Shown only now. If you lose it, make a new one.</p>
          </CopyField>
        )}
        {paused && <p role="note" className="text-sm text-status-warning-on-tint">This trigger is paused, so every call is refused until you turn it on.</p>}
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-text-secondary marker:text-text-tertiary">
          {steps.map((step, index) => <li key={index} className="pl-1">{step}</li>)}
        </ol>
      </ModalBody>
      <div className={cn('flex flex-shrink-0 justify-end px-6 pb-5 pt-3', expanded && 'w-full max-w-2xl')}><Button size="sm" onClick={onDone}>Done</Button></div>
    </>
  );
}
