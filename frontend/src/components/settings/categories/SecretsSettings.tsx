import { useState, type FormEvent } from 'react';
import { AlertTriangle, ExternalLink, KeyRound, Lock, MoreHorizontal, Plus, Search } from 'lucide-react';
import { cn } from '../../../utils/cn';
import { Button } from '../../ui/Button';
import { Dropdown, type DropdownItem } from '../../ui/Dropdown';
import { Input } from '../../ui/Input';
import { SecretValueInput } from '../../ui/SecretValueInput';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/Select';
import { SettingsSection } from '../../ui/SettingsSection';
import { Toggle } from '../../ui/Toggle';
import { SettingsPage } from '../SettingRow';
import { settingDomId } from '../catalog';
import { formatDistanceToNow } from '../../../../../shared/utils/timestampUtils';
import { useNow } from '../../notify/useNow';
import { leaseEndLabel } from '../../notify/notifyFormat';
import { LOCAL_MACHINE_ID } from '../../../../../shared/types/machineConnections';
import {
  leaseReferenceText,
  loginSiteOrigin,
  loginSitesProblem,
  paneSecretKey,
  paneSecretNameProblem,
  paneSecretProjectProblem,
  paneSecretReferenceProblem,
  SECRET_LEASE_DEFAULT_MS,
  type PaneLoginUse,
  type PaneSecretEdit,
  type PaneSecretReferenceSummary,
  type PaneSecretsOverview,
  type PaneSecretSummary,
  type PaneSecretWebsite,
  type SecretLeaseMachine,
  type SecretLeaseOnMachine,
  type SecretLeaseStartRequest,
  type SecretLeaseStartResult,
} from '../../../../../shared/types/paneSecrets';
import { usePaneSecrets, type RunSecretChange } from '../../../hooks/usePaneSecrets';
import { reportActionFailure } from '../../../stores/errorStore';
import { useOffersGroups, useSessionGroupsStore } from '../../../stores/sessionGroupsStore';
import { canSaveGroups, whereItWorks, type ListedSecret, type SecretGroups } from '../../secrets/secretGroups';
import { WhereItWorks } from '../../secrets/WhereItWorks';

const DOCS_URL = 'https://github.com/greenfield-inc/Pane/blob/main/docs/PANE_SECRETS.md';
const HOUR = 60 * 60 * 1000;
const LEASE_LENGTHS: Array<{ ms: number; label: string }> = [
  { ms: HOUR, label: '1 hour' },
  { ms: 4 * HOUR, label: '4 hours' },
  { ms: 8 * HOUR, label: '8 hours' },
  { ms: 24 * HOUR, label: '24 hours' },
  { ms: 72 * HOUR, label: '3 days' },
  { ms: 168 * HOUR, label: '7 days' },
];

function lengthLabel(ms: number): string {
  return LEASE_LENGTHS.find((length) => length.ms === ms)?.label ?? formatDuration(ms);
}

function ConfirmBar({ label, text, action, onConfirm, onCancel }: { label: string; text: string; action: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-surface-secondary px-3 py-2 text-sm text-text-secondary" role="group" aria-label={label}>
      <span className="min-w-0 flex-1">{text}</span>
      <Button type="button" variant="danger" size="sm" onClick={onConfirm}>{action}</Button>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
    </div>
  );
}

interface ReadSites {
  sites: string[];
  problem: string | null;
}

/** "12m", "1h 5m", "3d 2h"; under a minute reads "<1m". */
function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

/** Typed websites, separated by spaces, commas or lines, as exact origins. */
function readSites(typed: string): ReadSites {
  const parts = typed.split(/[\s,]+/).filter(Boolean);
  const bad = parts.find((part) => loginSiteOrigin(part) === null);
  if (bad) return { sites: [], problem: `"${bad}" can't be saved as a website. Use an https address, such as https://shop.example.` };
  const sites = [...new Set(parts.flatMap((part) => loginSiteOrigin(part) ?? []))];
  return { sites, problem: sites.length === 0 ? null : loginSitesProblem(sites) };
}

/** What the website fields hold while a form is open. */
interface WebsiteDraft {
  saved: boolean;
  typed: string;
  strict: boolean;
}

const NO_WEBSITE: WebsiteDraft = { saved: false, typed: '', strict: false };

/** The website a draft means, or null while what is typed can't be saved. */
function websiteOf(draft: WebsiteDraft): PaneSecretWebsite | null {
  if (!draft.saved) return { sites: [], strict: false };
  const { sites, problem } = readSites(draft.typed);
  return sites.length > 0 && !problem ? { sites, strict: draft.strict } : null;
}

/** What an Add form sends: nothing when no website was picked, so adding over a saved name keeps its website. */
function savedWebsite(draft: WebsiteDraft): PaneSecretWebsite | undefined {
  return draft.saved ? websiteOf(draft) ?? undefined : undefined;
}

function SwitchRow({ label, description, name, checked, onChange }: { label: string; description: string; name: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="flex items-start gap-3">
      <Toggle size="sm" className="mt-0.5 shrink-0" aria-label={name} checked={checked} onChange={onChange} />
      <div className="min-w-0">
        <p className="text-sm font-medium text-text-primary">{label}</p>
        <p className="text-xs text-text-tertiary">{description}</p>
      </div>
    </div>
  );
}

/** "Save a website" and, once it is on, the website and "Only on this website". `address` names the fields for screen readers. */
function WebsiteFields({ address, draft, onChange }: { address: string; draft: WebsiteDraft; onChange: (draft: WebsiteDraft) => void }) {
  const { sites, problem } = readSites(draft.typed);
  // A pasted address is saved as its site, and a lookalike shows as the address it really is.
  const means = sites.join(' ');
  return (
    <div className="space-y-3">
      <SwitchRow
        label="Save a website"
        description={draft.saved ? 'Agents start here when they need this secret.' : 'Off: it works on any website.'}
        name={`Save a website for ${address}`}
        checked={draft.saved}
        onChange={(saved) => onChange({ ...draft, saved })}
      />
      {draft.saved && (
        <div className="space-y-3 border-l border-border-secondary pl-4">
          <Input
            aria-label={`Website for ${address}`}
            placeholder="https://shop.example"
            value={draft.typed}
            onChange={(event) => onChange({ ...draft, typed: event.target.value })}
            error={problem ?? undefined}
            helperText={means && means !== draft.typed.trim() ? `Saved as ${means}` : undefined}
            className="font-mono text-sm"
            fullWidth
          />
          <SwitchRow
            label="Only on this website"
            description={draft.strict
              ? "Agents can fill it here and nowhere else. Commands can't use it, and only you can change it."
              : 'Off: it also works on other websites and in commands.'}
            name={`Only on this website for ${address}`}
            checked={draft.strict}
            onChange={(strict) => onChange({ ...draft, strict })}
          />
        </div>
      )}
    </div>
  );
}

/** Where the secret typed in an Add form will work: every group, or the groups a saved one of that name keeps. Sent only once the person picks. */
function useNewSecretGroups(listed: readonly ListedSecret[], project: string, name: string) {
  const offered = useOffersGroups();
  const groups = useSessionGroupsStore((state) => state.groups);
  const [chosen, choose] = useState<SecretGroups | undefined>(undefined);
  const kept = listed.find((secret) => secret.project === project.trim() && secret.name === name.trim())?.groups ?? null;
  return {
    chosen,
    ready: chosen === undefined || canSaveGroups(chosen, groups),
    field: (address: string) => (offered || kept) && (
      <WhereItWorks key={kept?.join() ?? 'every'} address={address} value={chosen === undefined ? kept : chosen} groups={groups} onChange={choose} />
    ),
  };
}

/** Whether a secret's row says where it works: when there are groups to choose, or it is kept to some. */
function useShowsGroups(secret: PaneSecretSummary | PaneSecretReferenceSummary): boolean {
  const offered = useOffersGroups();
  return secret.groups !== undefined || offered;
}

/** A listed secret's website, as its Edit form shows it. */
function listedWebsite(secret: PaneSecretSummary | PaneSecretReferenceSummary): PaneSecretWebsite {
  return { sites: secret.sites ?? secret.startSites ?? [], strict: Boolean(secret.sites) };
}

const sameGroups = (a: SecretGroups, b: SecretGroups) => JSON.stringify(a) === JSON.stringify(b);
const sameWebsite = (a: PaneSecretWebsite, b: PaneSecretWebsite) => a.strict === b.strict && a.sites.join(' ') === b.sites.join(' ');

/**
 * Edit: a new value (typed secrets only), the website and the groups. It sends only what the person changed. The website
 * follows the saved one until they touch it. If it then changes elsewhere, saving is refused and the form
 * shows what is saved now, keeping a typed value.
 */
function EditForm({ secret, leased, onSave, onCancel }: {
  secret: PaneSecretSummary | PaneSecretReferenceSummary;
  leased?: boolean;
  onSave: (edit: PaneSecretEdit) => Promise<boolean>;
  onCancel: () => void;
}) {
  const address = paneSecretKey(secret.project, secret.name);
  const typedHere = !('reference' in secret);
  const current = listedWebsite(secret);
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState<{ draft: WebsiteDraft; was: PaneSecretWebsite } | null>(null);
  const groups = useSessionGroupsStore((state) => state.groups);
  const showsGroups = useShowsGroups(secret);
  const currentGroups = secret.groups ?? null;
  const [regrouped, setRegrouped] = useState<{ to: SecretGroups; was: SecretGroups } | null>(null);
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  // The list is fresh by the time a refused save returns here.
  if (refused) {
    setRefused(false);
    if (touched && !sameWebsite(touched.was, current)) setTouched(null);
    if (regrouped && !sameGroups(regrouped.was, currentGroups)) setRegrouped(null);
  }
  const draft = touched?.draft ?? { saved: current.sites.length > 0, typed: current.sites.join(' '), strict: current.strict };
  const website = websiteOf(draft);
  const ready = website && (!regrouped || canSaveGroups(regrouped.to, groups));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!website || !ready) return;
    const edit: PaneSecretEdit = {};
    if (value) edit.value = value;
    if (touched && !sameWebsite(touched.was, website)) edit.website = { ...website, was: touched.was };
    if (regrouped && !sameGroups(regrouped.was, regrouped.to)) edit.groups = regrouped;
    if (!edit.value && !edit.website && !edit.groups) {
      onCancel();
      return;
    }
    setBusy(true);
    const saved = await onSave(edit);
    setBusy(false);
    if (saved) onCancel();
    else setRefused(true);
  };
  return (
    <form className="mt-3 space-y-3" onSubmit={(event) => void submit(event)} aria-label={`Edit ${address}`}>
      {typedHere && (
        <label className="block space-y-1">
          <span className="text-xs font-medium text-text-secondary">New value</span>
          <SecretValueInput
            autoFocus
            aria-label={`New value for ${address}`}
            placeholder="Leave empty to keep the current one"
            value={value}
            onValueChange={setValue}
            className="text-sm"
          />
        </label>
      )}
      <WebsiteFields address={address} draft={draft} onChange={(changed) => setTouched({ draft: changed, was: touched?.was ?? current })} />
      {showsGroups && <WhereItWorks key={currentGroups?.join() ?? 'every'} address={address} value={regrouped ? regrouped.to : currentGroups} groups={groups} onChange={(to) => setRegrouped({ to, was: regrouped ? regrouped.was : currentGroups })} />}
      {leased && <p className="text-xs text-text-tertiary">The lease running now keeps its rules, except that a removed website stops at once. The rest starts with the next lease.</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!ready || busy}>Save</Button>
      </div>
    </form>
  );
}

/** Where a secret works, when it was set, and its latest fills. */
function SecretDetails({ secret, uses }: { secret: PaneSecretSummary | PaneSecretReferenceSummary; uses: PaneLoginUse[] }) {
  const groups = useSessionGroupsStore((state) => state.groups);
  const showsGroups = useShowsGroups(secret);
  return (
    <div className="mt-1 space-y-0.5 text-xs text-text-tertiary">
      <p className="break-words" data-testid="pane-secret-site">
        {secret.sites && <><Lock className="mr-1 inline h-3 w-3 align-[-1px] text-text-secondary" aria-hidden="true" /><span className="text-text-secondary">Only on <span className="break-all font-mono">{secret.sites.join(', ')}</span></span></>}
        {!secret.sites && secret.startSites && <span className="text-text-secondary">Starts at <span className="break-all font-mono">{secret.startSites.join(', ')}</span></span>}
        {!secret.sites && !secret.startSites && 'Any website'}
        {showsGroups && <span className={cn(secret.groups && 'text-text-secondary')}> · {whereItWorks(secret.groups ?? null, groups)}</span>}
        <span title={`Set on ${secret.machine}`}> · set {formatDistanceToNow(secret.updatedAt)}</span>
      </p>
      {shownUses(uses).map((use) => (
        <p key={`${use.at}:${use.machine ?? ''}`} className="break-words" data-testid="pane-secret-use">
          {use.agent} in {use.pane} filled it on <span className="font-mono">{use.site}</span>{use.machine ? ` on ${use.machine}` : ''} {formatDistanceToNow(use.at)}
        </p>
      ))}
    </div>
  );
}

/** A row shows its three latest fills. */
const shownUses = (uses: readonly PaneLoginUse[]) => uses.slice(0, 3);

function usesOf(uses: readonly PaneLoginUse[], secret: { project: string; name: string }): PaneLoginUse[] {
  return uses.filter((use) => use.project === secret.project && use.name === secret.name);
}

/** Edit and the ⋯ menu at the end of a secret's line. */
function RowActions({ address, busy, items, onEdit }: { address: string; busy?: boolean; items: DropdownItem[]; onEdit: () => void }) {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1 [&_button]:h-8">
      <Button type="button" variant="secondary" size="sm" disabled={busy} aria-label={`Edit ${address}`} onClick={onEdit}>Edit</Button>
      <Dropdown
        menuLabel={`More for ${address}`}
        position="bottom-right"
        width="lg"
        trigger={(
          <Button type="button" variant="ghost" size="sm" aria-label={`More for ${address}`} disabled={busy} loading={busy}>
            {!busy && <MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
          </Button>
        )}
        items={items}
      />
    </span>
  );
}

function SecretRow({ secret, uses, moveVault, onSave, onDelete, onMove }: {
  secret: PaneSecretSummary;
  uses: PaneLoginUse[];
  moveVault: string | null;
  onSave: (edit: PaneSecretEdit) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
  onMove: () => Promise<boolean>;
}) {
  const [mode, setMode] = useState<'idle' | 'edit' | 'confirm-delete' | 'moving'>('idle');
  const address = paneSecretKey(secret.project, secret.name);
  const move: DropdownItem = {
    id: 'move',
    label: 'Move to 1Password',
    description: moveVault ? `Writes the value into a new item in ${moveVault}, then reads it from there` : 'Pick a 1Password vault for moved secrets first',
    disabled: !moveVault,
    onClick: () => {
      setMode('moving');
      void onMove().then(() => setMode('idle'));
    },
  };
  return (
    <div className="py-3" data-testid="pane-secret-row" data-secret={address}>
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-sm text-text-primary">{secret.name}</span>
        <span className="min-w-0 flex-1 font-mono text-xs tracking-widest text-text-muted" aria-hidden="true">••••••••</span>
        {(mode === 'idle' || mode === 'moving') && (
          <RowActions
            address={address}
            busy={mode === 'moving'}
            onEdit={() => setMode('edit')}
            items={[
              // A strict secret's value never leaves Pane for a command, and op is one.
              ...(secret.sites ? [] : [move]),
              { id: 'delete', label: 'Delete', variant: 'danger', onClick: () => setMode('confirm-delete') },
            ]}
          />
        )}
      </div>
      <SecretDetails secret={secret} uses={uses} />
      {mode === 'edit' && <EditForm secret={secret} onSave={onSave} onCancel={() => setMode('idle')} />}
      {mode === 'confirm-delete' && (
        <ConfirmBar
          label={`Delete ${address}`}
          text={`Delete ${address} from all your machines? Agents that use it stop getting it.`}
          action="Delete"
          onConfirm={() => void onDelete().then((deleted) => { if (!deleted) setMode('idle'); })}
          onCancel={() => setMode('idle')}
        />
      )}
    </div>
  );
}

/** A 1Password reference: its address, never a value, and whether this desktop holds a lease on it. */
function ReferenceRow({ reference, uses, leasedUntil, now, onSave, onDelete }: {
  reference: PaneSecretReferenceSummary;
  uses: PaneLoginUse[];
  onSave: (edit: PaneSecretEdit) => Promise<boolean>;
  leasedUntil: number | null;
  now: number;
  onDelete: () => Promise<boolean>;
}) {
  const [mode, setMode] = useState<'idle' | 'edit' | 'confirm-remove'>('idle');
  const address = paneSecretKey(reference.project, reference.name);
  return (
    <div className="py-3" data-testid="pane-secret-reference-row" data-secret={address}>
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-sm text-text-primary">{reference.name}</span>
        <span className="shrink-0 text-xs text-text-secondary">from 1Password</span>
        <span className="min-w-0 max-w-[18rem] truncate font-mono text-xs text-text-tertiary" title={reference.reference}>{reference.reference}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-text-tertiary" data-testid="pane-secret-lease-state">
          {leasedUntil ? `leased until ${leaseEndLabel(leasedUntil, now)}` : 'no lease'}
        </span>
        {mode === 'idle' && (
          <RowActions
            address={address}
            onEdit={() => setMode('edit')}
            items={[{ id: 'remove', label: 'Remove', variant: 'danger', onClick: () => setMode('confirm-remove') }]}
          />
        )}
      </div>
      <SecretDetails secret={reference} uses={uses} />
      {mode === 'edit' && <EditForm secret={reference} leased={leasedUntil !== null} onSave={onSave} onCancel={() => setMode('idle')} />}
      {mode === 'confirm-remove' && (
        <ConfirmBar
          label={`Remove ${address}`}
          text={`Remove ${address} from all your machines? Agents that use it stop getting it. The 1Password item stays.`}
          action="Remove"
          onConfirm={() => void onDelete().then((removed) => { if (!removed) setMode('idle'); })}
          onCancel={() => setMode('idle')}
        />
      )}
    </div>
  );
}

function AddReferenceForm({ typed, listed, onAdd, onCancel }: {
  typed: PaneSecretSummary[];
  listed: readonly ListedSecret[];
  onAdd: (project: string, name: string, reference: string, website?: PaneSecretWebsite, groups?: SecretGroups) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [project, setProject] = useState('');
  const [name, setName] = useState('');
  const [reference, setReference] = useState('');
  const [draft, setDraft] = useState(NO_WEBSITE);
  const where = useNewSecretGroups(listed, project, name);
  const website = websiteOf(draft);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const projectProblem = project ? paneSecretProjectProblem(project.trim()) : null;
  const nameProblem = name ? paneSecretNameProblem(name.trim()) : null;
  const referenceProblem = reference ? paneSecretReferenceProblem(reference.trim()) : null;
  const ready = project.trim() && name.trim() && reference.trim() && !projectProblem && !nameProblem && !referenceProblem && website && where.ready;
  const replacesTyped = typed.some((secret) => secret.project === project.trim() && secret.name === name.trim());
  const address = paneSecretKey(project.trim(), name.trim());
  const add = async () => {
    setBusy(true);
    let added = false;
    try {
      added = await onAdd(project.trim(), name.trim(), reference.trim(), savedWebsite(draft), where.chosen);
    } finally {
      setBusy(false);
    }
    if (added) onCancel();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    if (replacesTyped && !confirming) setConfirming(true);
    else void add();
  };
  return (
    <form className="space-y-2 rounded-md border border-border-secondary p-3" onSubmit={submit} aria-label="Add from 1Password">
      <div className="flex flex-wrap gap-2">
        <div className="min-w-[10rem] flex-1">
          <Input aria-label="Reference project" placeholder="Project, e.g. stripe" value={project} onChange={(event) => { setProject(event.target.value); setConfirming(false); }} error={projectProblem ?? undefined} className="font-mono text-sm" autoFocus fullWidth />
        </div>
        <div className="min-w-[10rem] flex-1">
          <Input aria-label="Reference name" placeholder="NAME, e.g. STRIPE_SECRET_KEY" value={name} onChange={(event) => { setName(event.target.value); setConfirming(false); }} error={nameProblem ?? undefined} className="font-mono text-sm" fullWidth />
        </div>
      </div>
      <Input
        aria-label="1Password reference"
        placeholder="op://vault/item/field"
        value={reference}
        onChange={(event) => setReference(event.target.value)}
        error={referenceProblem ?? undefined}
        helperText={referenceProblem ? undefined : 'In 1Password, open the item and choose Copy Secret Reference on the field.'}
        className="font-mono text-sm"
        fullWidth
      />
      <WebsiteFields address="the new reference" draft={draft} onChange={setDraft} />
      {where.field('the new reference')}
      {confirming ? (
        <ConfirmBar
          label={`Replace ${address}`}
          text={`${address} is a typed secret. Adding this reference deletes the typed value on every machine.`}
          action="Replace"
          onConfirm={() => void add()}
          onCancel={() => setConfirming(false)}
        />
      ) : (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
          <Button type="submit" size="sm" disabled={!ready || busy}>Add reference</Button>
        </div>
      )}
    </form>
  );
}

function LeaseLengthSelect({ project, lengthMs, onChange }: { project: string; lengthMs: number; onChange: (ms: number) => void }) {
  const known = LEASE_LENGTHS.some((length) => length.ms === lengthMs);
  return (
    <Select value={String(lengthMs)} onValueChange={(value) => onChange(Number(value))}>
      <SelectTrigger aria-label={`Lease length for ${project}`} className="h-[30px] w-[120px]"><SelectValue /></SelectTrigger>
      <SelectContent>
        {!known && <SelectItem value={String(lengthMs)}>{lengthLabel(lengthMs)}</SelectItem>}
        {LEASE_LENGTHS.map((length) => (
          <SelectItem key={length.ms} value={String(length.ms)}>{length.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Check({ label, checked, disabled, onChange, note, address }: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  note?: string | null;
  /** The 1Password item this name reads from, so the person sees what they lease. */
  address?: string;
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-text-primary">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 rounded border-border-primary accent-interactive" />
      <span className={cn('min-w-0', disabled && 'text-text-muted')}>
        {label}
        {address && <span className="block break-all font-mono text-xs text-text-tertiary">{address}</span>}
        {note && <span className="block text-xs text-text-tertiary">{note}</span>}
      </span>
    </label>
  );
}

function toggled(set: ReadonlySet<string>, value: string, on: boolean): Set<string> {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Whether a row's shown text (project, name, websites, 1Password address, the sites of its latest fills) contains the search, ignoring case. Never values. */
function rowMatches(secret: PaneSecretSummary | PaneSecretReferenceSummary, uses: readonly PaneLoginUse[], query: string): boolean {
  const shown = [secret.project, secret.name, ...(secret.sites ?? []), ...(secret.startSites ?? []), 'reference' in secret ? secret.reference : '', ...shownUses(uses).map((use) => use.site)];
  return shown.some((text) => text.toLowerCase().includes(query));
}

/** Start lease: the project's references and the machines to hold them, defaulting to all names on this desktop. */
function StartLeaseForm({ project, references, machines, lengthMs, now, onStart, onCancel }: {
  project: string;
  references: PaneSecretReferenceSummary[];
  machines: SecretLeaseMachine[];
  lengthMs: number;
  now: number;
  onStart: (request: SecretLeaseStartRequest) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [names, setNames] = useState(() => new Set(references.map((reference) => reference.name)));
  const [picked, setPicked] = useState(() => new Set(machines.some((machine) => machine.id === LOCAL_MACHINE_ID && !machine.refusal) ? [LOCAL_MACHINE_ID] : []));
  const [busy, setBusy] = useState(false);
  const shown = new Map(references.map((reference) => [reference.name, leaseReferenceText(reference.reference, reference.sites)]));
  const start = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    let ok = false;
    try {
      // Sent in the order shown, whatever order they were ticked in.
      ok = await onStart({
        project,
        names: references.flatMap((reference) => (names.has(reference.name) ? [reference.name] : [])),
        references: Object.fromEntries(shown),
        machines: machines.flatMap((machine) => (picked.has(machine.id) ? [machine.id] : [])),
      });
    } finally {
      setBusy(false);
    }
    if (ok) onCancel();
  };
  return (
    <form className="space-y-3 rounded-md border border-border-secondary p-3" onSubmit={(event) => void start(event)} aria-label={`Start lease for ${project}`}>
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs font-medium text-text-secondary">Secrets</legend>
        {references.map((reference) => (
          <Check key={reference.name} label={reference.name} address={shown.get(reference.name)} checked={names.has(reference.name)} onChange={(on) => setNames(toggled(names, reference.name, on))} />
        ))}
      </fieldset>
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs font-medium text-text-secondary">Machines</legend>
        {machines.map((machine) => (
          <Check
            key={machine.id}
            label={machine.name}
            checked={picked.has(machine.id)}
            disabled={Boolean(machine.refusal)}
            note={machine.refusal ?? (machine.memoryOnly ? 'Held in memory: ends if Pane restarts there.' : null)}
            onChange={(on) => setPicked(toggled(picked, machine.id, on))}
          />
        ))}
      </fieldset>
      <p className="text-xs text-text-tertiary">
        Lasts {lengthLabel(lengthMs)}, until {leaseEndLabel(now + lengthMs, now)}. 1Password asks once.
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" className="min-w-[7.5rem]" loading={busy} disabled={busy || names.size === 0 || picked.size === 0}>Start lease</Button>
      </div>
    </form>
  );
}

/** "1Password vault for moved secrets": loads vault names on request, since listing them may prompt. */
function MoveVaultPicker({ moveVault, run }: { moveVault: string | null; run: RunSecretChange }) {
  const [vaults, setVaults] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      const outcome = await run(() => window.electronAPI.paneSecrets.listVaults(), 'Pane could not list your 1Password vaults.');
      if (outcome.ok) setVaults(outcome.data ?? []);
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="pane-secrets-move-vault">
      <span className="text-text-secondary">1Password vault for moved secrets:</span>
      {/* The open picker shows the current vault itself. */}
      {!vaults && <span className="font-mono text-text-primary">{moveVault ?? 'none picked'}</span>}
      {vaults ? (
        <Select value={moveVault ?? undefined} onValueChange={(vault) => void run(() => window.electronAPI.paneSecrets.setMoveVault(vault), `Pane could not save ${vault} as the vault.`).then(() => setVaults(null))}>
          <SelectTrigger aria-label="1Password vault for moved secrets" className="h-[30px] w-[180px]"><SelectValue placeholder="Pick a vault" /></SelectTrigger>
          <SelectContent>
            {vaults.map((vault) => <SelectItem key={vault} value={vault}>{vault}</SelectItem>)}
          </SelectContent>
        </Select>
      ) : (
        <Button type="button" variant="secondary" size="sm" className="min-w-[8.5rem]" loading={loading} disabled={loading} title="Reads your vault names from 1Password, which may ask you to approve." onClick={() => void load()}>
          {moveVault ? 'Change vault' : 'Choose vault'}
        </Button>
      )}
    </div>
  );
}

/** Active leases, one row per lease with every machine that holds it. */
function ActiveLeases({ leases, now, run }: { leases: SecretLeaseOnMachine[]; now: number; run: RunSecretChange }) {
  const [confirmingAll, setConfirmingAll] = useState(false);
  const groups = new Map<string, SecretLeaseOnMachine[]>();
  for (const lease of leases) groups.set(lease.id, [...(groups.get(lease.id) ?? []), lease]);
  return (
    <SettingsSection title="Active leases" icon={<KeyRound className="h-4 w-4" />} spacing="sm">
      <div className="divide-y divide-border-secondary">
        {[...groups].map(([id, held]) => {
          const lease = held[0];
          const endsAt = Date.parse(lease.expiresAt);
          return (
            <div key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3" data-testid="pane-secret-lease" data-lease={id}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-text-primary">
                  <span className="font-medium">{lease.project}</span> <span className="font-mono">{lease.names.join(', ')}</span>
                </div>
                <div className="truncate text-xs text-text-tertiary">
                  On {held.map((copy) => copy.machine + (copy.memoryOnly ? ' (in memory)' : '')).join(', ')} · {formatDuration(Math.max(0, endsAt - now))} left, ends {leaseEndLabel(endsAt, now)} · asked by {lease.requestedBy}
                </div>
              </div>
              <Button type="button" variant="secondary" size="sm" onClick={() => void run(() => window.electronAPI.paneSecrets.endLease(id), 'Pane could not end the lease.')}>End now</Button>
            </div>
          );
        })}
      </div>
      {/* One child of the section, so its row dividers don't draw a short line over the button. */}
      <div className="space-y-2">
        {confirmingAll ? (
          <ConfirmBar
            label="End all leases"
            text="End every lease on all your machines? Agents stop getting these secrets until a new lease starts."
            action="End all"
            onConfirm={() => void run(() => window.electronAPI.paneSecrets.endAllLeases(), 'Pane could not end your leases.').then(() => setConfirmingAll(false))}
            onCancel={() => setConfirmingAll(false)}
          />
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingAll(true)}>End all</Button>
        )}
        <p className="text-xs text-text-tertiary">A command already running keeps the values it started with.</p>
      </div>
    </SettingsSection>
  );
}

function AddSecretForm({ listed, onAdd, onCancel }: { listed: readonly ListedSecret[]; onAdd: (project: string, name: string, value: string, website?: PaneSecretWebsite, groups?: SecretGroups) => Promise<boolean>; onCancel: () => void }) {
  const [project, setProject] = useState('');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [draft, setDraft] = useState(NO_WEBSITE);
  const where = useNewSecretGroups(listed, project, name);
  const website = websiteOf(draft);
  const [busy, setBusy] = useState(false);
  const projectProblem = project ? paneSecretProjectProblem(project.trim()) : null;
  const nameProblem = name ? paneSecretNameProblem(name.trim()) : null;
  const ready = project.trim() && name.trim() && value && !projectProblem && !nameProblem && website && where.ready;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    const sent = value;
    setValue('');
    const added = await onAdd(project.trim(), name.trim(), sent, savedWebsite(draft), where.chosen);
    setBusy(false);
    if (added) onCancel();
  };
  return (
    <form className="space-y-2 rounded-md border border-border-secondary p-3" onSubmit={(event) => void submit(event)} aria-label="Add a secret">
      <div className="flex flex-wrap gap-2">
        <div className="min-w-[10rem] flex-1">
          <Input aria-label="Secret project" placeholder="Project, e.g. stripe" value={project} onChange={(event) => setProject(event.target.value)} error={projectProblem ?? undefined} className="font-mono text-sm" autoFocus fullWidth />
        </div>
        <div className="min-w-[10rem] flex-1">
          <Input aria-label="Secret name" placeholder="NAME, e.g. STRIPE_SECRET_KEY" value={name} onChange={(event) => setName(event.target.value)} error={nameProblem ?? undefined} className="font-mono text-sm" fullWidth />
        </div>
      </div>
      <SecretValueInput aria-label="Secret value" placeholder="Value" value={value} onValueChange={setValue} className="font-mono text-sm" />
      <WebsiteFields address="the new secret" draft={draft} onChange={setDraft} />
      {where.field('the new secret')}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!ready || busy}>Save securely</Button>
      </div>
    </form>
  );
}

/** One project: its typed secrets and 1Password references, its lease length, and Start lease. */
function ProjectSection({ project, overview, query, now, run, edit, remove }: {
  project: string;
  overview: PaneSecretsOverview;
  query: string;
  now: number;
  run: RunSecretChange;
  edit: (project: string, name: string, edit: PaneSecretEdit) => Promise<boolean>;
  remove: (project: string, name: string) => Promise<boolean>;
}) {
  const [leasing, setLeasing] = useState(false);
  const [result, setResult] = useState<SecretLeaseStartResult | null>(null);
  const secrets = overview.secrets.filter((secret) => secret.project === project).sort(byName);
  const references = overview.references.filter((reference) => reference.project === project).sort(byName);
  const lengthMs = overview.leaseLengths[project] ?? SECRET_LEASE_DEFAULT_MS;
  const leasedUntil = (name: string): number | null => overview.leases.reduce<number | null>((latest, lease) => {
    if (lease.machineId !== LOCAL_MACHINE_ID || lease.project !== project || !lease.names.includes(name)) return latest;
    const ends = Date.parse(lease.expiresAt);
    return latest === null || ends > latest ? ends : latest;
  }, null);
  const start = async (request: SecretLeaseStartRequest) => {
    const outcome = await run(() => window.electronAPI.paneSecrets.startLease(request), `Pane could not start a lease for ${project}.`);
    if (outcome.ok) setResult(outcome.data ?? null);
    return outcome.ok;
  };
  return (
    <SettingsSection title={project} icon={<KeyRound className="h-4 w-4" />} spacing="sm">
      <div className="divide-y divide-border-secondary">
        {secrets.filter((secret) => rowMatches(secret, usesOf(overview.loginUses, secret), query)).map((secret) => (
          <SecretRow
            key={`typed:${secret.name}`}
            secret={secret}
            uses={usesOf(overview.loginUses, secret)}
            moveVault={overview.moveVault}
            onSave={(changes) => edit(project, secret.name, changes)}
            onDelete={() => remove(project, secret.name)}
            onMove={async () => (await run(() => window.electronAPI.paneSecrets.moveToOnePassword(project, secret.name), `Pane could not move ${paneSecretKey(project, secret.name)} to 1Password.`)).ok}
          />
        ))}
        {references.filter((reference) => rowMatches(reference, usesOf(overview.loginUses, reference), query)).map((reference) => (
          <ReferenceRow
            key={`ref:${reference.name}`}
            reference={reference}
            uses={usesOf(overview.loginUses, reference)}
            onSave={(changes) => edit(project, reference.name, changes)}
            leasedUntil={leasedUntil(reference.name)}
            now={now}
            onDelete={() => remove(project, reference.name)}
          />
        ))}
      </div>
      {references.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
            <span>Lease length</span>
            <LeaseLengthSelect
              project={project}
              lengthMs={lengthMs}
              onChange={(ms) => void run(() => window.electronAPI.paneSecrets.setLeaseLength(project, ms), `Pane could not save the lease length for ${project}.`)}
            />
            {!leasing && (
              <Button type="button" variant="secondary" size="sm" onClick={() => { setResult(null); setLeasing(true); }}>Start lease</Button>
            )}
          </div>
          {leasing && (
            <StartLeaseForm
              project={project}
              references={references}
              machines={overview.machines}
              lengthMs={lengthMs}
              now={now}
              onStart={start}
              onCancel={() => setLeasing(false)}
            />
          )}
          {result && (
            <div className="text-sm" data-testid="pane-secrets-lease-result">
              {result.machines.length > 0 && (
                <p className="text-text-secondary">Leased until {leaseEndLabel(Date.parse(result.expiresAt), now)} on {result.machines.join(', ')}.</p>
              )}
              {result.refused.map((refused) => (
                <p key={refused.machine} className="text-status-warning">Not sent to {refused.machine}: {refused.reason}</p>
              ))}
            </div>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

/** Settings → Secrets: this computer's Pane secrets and 1Password leases. Values go in only; none is ever shown. */
export function SecretsSettings() {
  const { overview, error, run } = usePaneSecrets();
  const [adding, setAdding] = useState<'typed' | 'reference' | null>(null);
  const [search, setSearch] = useState('');
  const now = useNow();

  const listed = [...(overview?.secrets ?? []), ...(overview?.references ?? [])];
  // With groups turned off, a secret kept to some still says so and can be let out again.
  const anyLimited = listed.some((secret) => secret.groups);
  const offered = useOffersGroups();

  const set = async (project: string, name: string, value: string, website?: PaneSecretWebsite, groups?: SecretGroups) =>
    (await run(() => window.electronAPI.paneSecrets.set(project, name, value, website, groups), `Pane could not save ${paneSecretKey(project, name)}.`)).ok;
  const remove = async (project: string, name: string) =>
    (await run(() => window.electronAPI.paneSecrets.delete(project, name), `Pane could not delete ${paneSecretKey(project, name)}.`)).ok;
  const edit = async (project: string, name: string, changes: PaneSecretEdit) =>
    (await run(() => window.electronAPI.paneSecrets.edit(project, name, changes), `Pane could not save ${paneSecretKey(project, name)}.`)).ok;
  const setReference = async (project: string, name: string, reference: string, website?: PaneSecretWebsite, groups?: SecretGroups) =>
    (await run(() => window.electronAPI.paneSecrets.setReference(project, name, reference, website, groups), `Pane could not add ${paneSecretKey(project, name)}.`)).ok;

  const projects = [...new Set(listed.map((secret) => secret.project))].sort((a, b) => a.localeCompare(b));
  const query = search.trim().toLowerCase();
  const shownProjects = projects.filter((project) => listed.some((secret) => secret.project === project && rowMatches(secret, usesOf(overview?.loginUses ?? [], secret), query)));

  return (
    <SettingsPage title="Secrets" description="Values your agents asked for or you added, synced to every machine you saved in Pane.">
      <div id={settingDomId('pane-secrets')} data-setting-id="pane-secrets" tabIndex={-1} className="space-y-6 outline-none">
        <div className="space-y-2">
          <p className="text-sm text-text-secondary">
            {offered || anyLimited
              ? 'Your agents can use these in a command or to sign in to a website, in the groups each one works in. That prevents mix-ups; agents run as you, so it isn\u2019t a lock.'
              : 'Any agent on your machines can use these, in a command or to sign in to a website.'} Values are never shown again.
            One marked <Lock className="inline h-3 w-3 align-[-1px]" aria-label="with a lock" /> works only on its website, not in commands.
            A 1Password secret has a value only while a lease you start is active.{' '}
            <button type="button" className="inline-flex items-center gap-1 text-interactive hover:underline" onClick={() => void reportActionFailure('Could not open the link', window.electronAPI.openExternal(DOCS_URL))}>
              How secrets work <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
          </p>
          {overview && !overview.storage.encrypted && (
            <p className="flex items-center gap-1.5 text-sm text-status-warning" data-testid="pane-secrets-unencrypted">
              <AlertTriangle className="h-4 w-4 shrink-0" /> Stored unencrypted on this host (no OS keyring).
            </p>
          )}
          {error && <p className="text-sm text-status-error" role="alert">{error}</p>}
        </div>

        {projects.length > 0 && (
          <div className="space-y-2">
            <label className="flex h-8 items-center gap-1.5 rounded-md border border-transparent bg-field px-2 text-sm text-text-tertiary focus-within:border-border-focus pane-field-edge">
              <Search className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search secrets"
                placeholder="Search by name or website"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-tertiary"
              />
            </label>
            {shownProjects.length === 0 && <p className="text-sm text-text-tertiary">No secrets match “{search.trim()}”.</p>}
          </div>
        )}
        {adding === 'typed' && <AddSecretForm listed={listed} onAdd={set} onCancel={() => setAdding(null)} />}
        {adding === 'reference' && <AddReferenceForm typed={overview?.secrets ?? []} listed={listed} onAdd={setReference} onCancel={() => setAdding(null)} />}
        {!adding && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setAdding('typed')}>
              Add secret
            </Button>
            <Button type="button" variant="secondary" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setAdding('reference')}>
              Add from 1Password
            </Button>
          </div>
        )}
        {overview && <MoveVaultPicker moveVault={overview.moveVault} run={run} />}

        {overview && projects.length === 0 && (
          <p className="text-sm text-text-tertiary">No secrets yet. When an agent asks you for one, or you add one, it shows here.</p>
        )}
        {overview && shownProjects.map((project) => (
          <ProjectSection key={project} project={project} overview={overview} query={query} now={now} run={run} edit={edit} remove={remove} />
        ))}
        {overview && overview.leases.length > 0 && <ActiveLeases leases={overview.leases} now={now} run={run} />}
      </div>
    </SettingsPage>
  );
}
