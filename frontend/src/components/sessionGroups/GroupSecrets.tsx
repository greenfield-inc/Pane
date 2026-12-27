import { useRef, useState, type FormEvent } from 'react';
import { MoreHorizontal, Plus, X } from 'lucide-react';
import { paneSecretKey, paneSecretNameProblem, paneSecretProjectProblem, type PaneSecretsOverview } from '../../../../shared/types/paneSecrets';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import type { RunSecretChange } from '../../hooks/usePaneSecrets';
import { useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { isImeComposing } from '../../utils/ime';
import { canSaveGroups, secretsOfGroup, type ListedSecret, type SecretGroups } from '../secrets/secretGroups';
import { WhereItWorks } from '../secrets/WhereItWorks';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { SecretValueInput } from '../ui/SecretValueInput';

const CARD = 'space-y-3 rounded-lg border border-border-secondary bg-bg-primary p-4';

/** A group's secrets, beside its page. Values go in only; none is ever shown. */
export function GroupSecrets({ group, overview, error, run, onClose }: {
  group: SessionGroup;
  overview: PaneSecretsOverview | null;
  error: string | null;
  run: RunSecretChange;
  onClose: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  // Focus goes back to Add, so the next Esc closes the panel and not the page.
  const closeForm = () => { setAdding(false); requestAnimationFrame(() => addRef.current?.focus()); };
  const { own, shared } = overview ? secretsOfGroup(overview, group.id) : { own: [], shared: [] };
  return (
    <aside aria-label="Secrets" data-testid="group-secrets" className="m-2 ml-0 w-[360px] shrink-0 overflow-y-auto rounded-lg bg-surface-secondary px-[18px] pb-6 pt-4 max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-20 max-[1100px]:shadow-lg">
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold text-text-primary">Secrets</h2>
        <button type="button" autoFocus aria-label="Close secrets" onClick={onClose} className="-mr-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"><X className="h-4 w-4" aria-hidden="true" /></button>
      </div>
      <div className="mb-4 mt-2.5 flex items-start justify-between gap-3">
        <p className="text-[13px] leading-snug text-text-tertiary">Agents use these in commands and on websites. Values are never shown.</p>
        {!adding && <Button ref={addRef} type="button" variant="ghost" size="sm" className="needs-full-access shrink-0" icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>Add</Button>}
      </div>
      {error && <p role="alert" className="mb-3 text-[13px] text-status-error">{error}</p>}
      {adding && overview && <AddForm group={group} overview={overview} run={run} onDone={closeForm} />}
      {overview && (
        <>
          <SecretList title="For this group" empty={`None yet. One added here works only in ${group.name}.`} group={group} secrets={own} run={run} />
          <SecretList title="Shared by every group" empty="None." group={group} secrets={shared} run={run} />
        </>
      )}
      <p className="mt-6 text-[12.5px] leading-relaxed text-text-tertiary">This keeps a Session from picking up another group&rsquo;s key by mistake. Agents run as you, so it isn&rsquo;t a lock.</p>
    </aside>
  );
}

function SecretList({ title, empty, group, secrets, run }: { title: string; empty: string; group: SessionGroup; secrets: ListedSecret[]; run: RunSecretChange }) {
  return (
    <section aria-label={title} className="mt-5">
      <h3 className="text-[12.5px] font-medium text-text-tertiary">{title}</h3>
      {secrets.length === 0 && <p className="mt-2 text-[13px] text-text-tertiary">{empty}</p>}
      {secrets.map((secret) => <SecretEntry key={paneSecretKey(secret.project, secret.name)} group={group} secret={secret} run={run} />)}
    </section>
  );
}

function SecretEntry({ group, secret, run }: { group: SessionGroup; secret: ListedSecret; run: RunSecretChange }) {
  const groups = useSessionGroupsStore(state => state.groups);
  const address = paneSecretKey(secret.project, secret.name);
  const was = secret.groups ?? null;
  // What the person saw when they opened the change: a change made elsewhere since is refused, not overwritten.
  const [change, setChange] = useState<{ to: SecretGroups; was: SecretGroups } | null>(null);
  const others = groups.filter(item => item.id !== group.id && secret.groups?.includes(item.id)).map(item => item.name);
  const details = [secret.project, 'reference' in secret && 'from 1Password', others.length > 0 && `also in ${others.join(', ')}`].filter(Boolean).join(' · ');
  const done = async () => {
    if (!change) return;
    if (JSON.stringify(change.to) !== JSON.stringify(change.was)) {
      await run(() => window.electronAPI.paneSecrets.edit(secret.project, secret.name, { groups: change }), `Pane could not change where ${address} works.`);
    }
    setChange(null);
  };
  return (
    <div className="mt-3" data-testid="group-secret" data-secret={address}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[13px] text-text-primary">{secret.name}</p>
          <p className="truncate text-[12.5px] text-text-tertiary">{details}</p>
        </div>
        <button type="button" aria-label={`Change where ${address} works`} aria-expanded={change !== null} onClick={() => setChange(change ? null : { to: was, was })}
          className="needs-full-access inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"><MoreHorizontal className="h-4 w-4" aria-hidden="true" /></button>
      </div>
      {change && (
        <div className={`mt-2 ${CARD}`}>
          <WhereItWorks address={address} value={change.to} groups={groups} onChange={to => setChange({ ...change, to })} />
          <div className="flex justify-end"><Button type="button" size="sm" disabled={!canSaveGroups(change.to, groups)} onClick={() => void done()}>Done</Button></div>
        </div>
      )}
    </div>
  );
}

function AddForm({ group, overview, run, onDone }: { group: SessionGroup; overview: PaneSecretsOverview; run: RunSecretChange; onDone: () => void }) {
  const allGroups = useSessionGroupsStore(state => state.groups);
  const [typedProject, setProject] = useState('');
  const [typedName, setName] = useState('');
  const [value, setValue] = useState('');
  const [groups, setGroups] = useState<SecretGroups>([group.id]);
  const [busy, setBusy] = useState(false);
  const project = typedProject.trim();
  const name = typedName.trim();
  // Adding here says where a new secret works; it never replaces one that other groups may be using.
  const exists = [...overview.secrets, ...overview.references].some(secret => secret.project === project && secret.name === name);
  const projectProblem = project ? paneSecretProjectProblem(project) : null;
  const nameProblem = name ? paneSecretNameProblem(name) ?? (exists ? 'You already have this one. Change where it works instead.' : null) : null;
  const ready = project && name && value && !projectProblem && !nameProblem && canSaveGroups(groups, allGroups);
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    const { ok } = await run(() => window.electronAPI.paneSecrets.set(project, name, value, undefined, groups), `Pane could not save ${paneSecretKey(project, name)}.`);
    setBusy(false);
    if (ok) onDone();
  };
  return (
    <form className={CARD} aria-label="Add a secret" onSubmit={event => void add(event)}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event)) return;
        event.preventDefault();
        onDone();
      }}>
      <Input aria-label="Secret project" placeholder="Project, e.g. stripe" value={typedProject} onChange={event => setProject(event.target.value)} error={projectProblem ?? undefined} className="font-mono text-sm" autoFocus fullWidth />
      <Input aria-label="Secret name" placeholder="NAME, e.g. STRIPE_SECRET_KEY" value={typedName} onChange={event => setName(event.target.value)} error={nameProblem ?? undefined} className="font-mono text-sm" fullWidth />
      <SecretValueInput aria-label="Secret value" placeholder="Value" value={value} onValueChange={setValue} className="font-mono text-sm" />
      <WhereItWorks address="the new secret" value={groups} groups={allGroups} onChange={setGroups} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!ready || busy}>Add secret</Button>
      </div>
    </form>
  );
}
