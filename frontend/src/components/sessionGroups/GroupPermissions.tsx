import { useId, useState } from 'react';
import { ACCOUNT_VENDOR_INFO, ACCOUNT_VENDORS, isAccountId, type AccountChoices, type AccountVendor } from '../../../../shared/types/agentAccounts';
import type { GroupProject, SessionGroupInput } from '../../../../shared/types/sessionGroups';
import { useAccountsStore } from '../../stores/accountsStore';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { BesidePanel } from './BesidePanel';
import type { ShownPermissions } from './permissionsShown';

/** What a group's agents sign in with and where they open Panes, beside its page. Each change saves by itself. */
export function GroupPermissions({ shown, projects, save, onClose }: { shown: ShownPermissions; projects: GroupProject[]; save: (change: SessionGroupInput) => void; onClose: () => void }) {
  return (
    <BesidePanel title="Permissions" testId="group-permissions" onClose={onClose}>
      <section aria-label="Accounts" className="mt-3">
        <h3 className="text-[13px] font-medium text-text-primary">Accounts</h3>
        <p className="mb-2 mt-1 text-[12.5px] leading-snug text-text-tertiary">What its agents sign in with. A Session can still choose its own.</p>
        {ACCOUNT_VENDORS.map(vendor => <AccountChoice key={vendor} vendor={vendor} accounts={shown.accounts} onChange={accounts => save({ accounts })} />)}
        <p className="mt-2 text-[12.5px] leading-snug text-text-tertiary">Workers on another computer use the default there.</p>
      </section>
      <ProjectChoice chosen={shown.projects} projects={projects} onChange={chosen => save({ projects: chosen })} />
      <p className="mt-6 text-[12.5px] leading-relaxed text-text-tertiary">New agents and new Panes follow a change; running ones go on. These stop mix-ups, such as work in the wrong client&rsquo;s project. Agents run as you, so they aren&rsquo;t a lock.</p>
    </BesidePanel>
  );
}

const DEFAULT = 'default';

function AccountChoice({ vendor, accounts, onChange }: { vendor: AccountVendor; accounts: AccountChoices; onChange: (accounts: AccountChoices) => void }) {
  const known = useAccountsStore(state => state.accounts);
  const { label } = ACCOUNT_VENDOR_INFO[vendor];
  const chosen = accounts[vendor];
  const listed = known.filter(account => account.vendor === vendor && !account.removed);
  const pick = (value: string) => {
    const { [vendor]: _before, ...others } = accounts;
    onChange(isAccountId(value) ? { ...others, [vendor]: value } : others);
  };
  return (
    <div className="mt-1.5 flex items-center gap-3">
      <span className="w-[72px] shrink-0 text-[13px] text-text-primary">{label}</span>
      <Select value={chosen ?? DEFAULT} onValueChange={pick}>
        <SelectTrigger aria-label={`${label} account`} className="needs-full-access h-8 min-w-0 flex-1 text-[13px]"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT}>The computer&rsquo;s default</SelectItem>
          {listed.map(account => <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>)}
          {chosen && !listed.some(account => account.id === chosen) && <SelectItem value={chosen}>{chosen.split('/')[1]} (not on this computer)</SelectItem>}
        </SelectContent>
      </Select>
    </div>
  );
}

const RADIO = 'h-4 w-4 shrink-0 accent-interactive';

function ProjectChoice({ chosen, projects, onChange }: { chosen: GroupProject[] | null; projects: GroupProject[]; onChange: (chosen: GroupProject[] | null) => void }) {
  const radio = useId();
  // "Only these" with nothing ticked yet isn't saved: the group keeps any project until the first tick.
  const [choosing, setChoosing] = useState(false);
  const only = chosen !== null || choosing;
  const ticked = chosen ?? [];
  const isTicked = (project: GroupProject) => ticked.some(item => item.key === project.key);
  const elsewhere = ticked.filter(item => !projects.some(project => project.key === item.key));
  const toggle = (project: GroupProject) => onChange(isTicked(project) ? ticked.filter(item => item.key !== project.key) : [...ticked, project]);
  const row = (project: GroupProject, note = '') => (
    <label key={project.key} className="flex items-center gap-2 text-[13px] text-text-secondary">
      <input type="checkbox" checked={isTicked(project)} disabled={ticked.length === 1 && isTicked(project)} onChange={() => toggle(project)}
        className="needs-full-access h-4 w-4 shrink-0 rounded border-border-primary accent-interactive" />
      <span className="min-w-0 truncate" title={project.name}>{project.name}</span>
      {note && <span className="shrink-0 text-[12px] text-text-tertiary">{note}</span>}
    </label>
  );
  return (
    <fieldset aria-label="Projects" className="mt-6 min-w-0 space-y-2">
      <legend className="text-[13px] font-medium text-text-primary">Projects</legend>
      <p className="text-[12.5px] leading-snug text-text-tertiary">Where its Sessions open new Panes. You can still open one anywhere yourself.</p>
      <label className="flex items-center gap-2.5 text-[13px] text-text-primary">
        <input type="radio" name={radio} checked={!only} onChange={() => { setChoosing(false); if (chosen) onChange(null); }} className={`needs-full-access ${RADIO}`} />
        Any project
      </label>
      <label className="flex items-center gap-2.5 text-[13px] text-text-primary">
        <input type="radio" name={radio} checked={only} onChange={() => setChoosing(true)} className={`needs-full-access ${RADIO}`} />
        Only these
      </label>
      {only && (
        <div className="space-y-2 pl-[26px]">
          {projects.map(project => row(project))}
          {elsewhere.map(project => row(project, 'not on this computer'))}
          {ticked.length < 2 && <p className="text-[12.5px] text-text-tertiary">{ticked.length === 0 ? 'Tick at least one. Until then it is any project.' : 'To untick the last one, pick Any project.'}</p>}
        </div>
      )}
    </fieldset>
  );
}
