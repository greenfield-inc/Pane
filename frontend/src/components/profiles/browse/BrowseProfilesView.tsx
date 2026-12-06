import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, ExternalLink, MoreHorizontal, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import type { ProfileCatalog, ProfileCatalogProfile, ProfileCatalogSource, ProfileInstallOptions, ProfileSourceLookup } from '../../../../../shared/types/profileCatalog';
import { useProfileCatalogStore } from '../../../stores/profileCatalogStore';
import { useProfilesStore } from '../../../stores/profilesStore';
import { cn } from '../../../utils/cn';
import { openLink } from '../../../utils/openLink';
import { Modal } from '../../ui/Modal';
import { Button } from '../../ui/Button';
import { Dropdown, DropdownMenuItem, type DropdownItem } from '../../ui/Dropdown';
import { TODOS_HEADER_BUTTON } from '../../todos/todoStyles';
import { ProfileAvatar } from '../ProfileAvatar';
import { catalogFooter, catalogPicture, catalogTitle, installExpect, lookupText, previewAction, refreshedLine, runsAs, sourceProblems, uninstallTargetFor, visibleProfiles, type UninstallTarget } from './browseProfiles';
import { UninstallProfileDialog } from './UninstallProfileDialog';

/**
 * Browse profiles (T-164 simplified design, state 5; P-11, P-12, P-13): its own view, opened by a
 * button on Profiles, with "Profiles" to go back at the top. Cards (photo, name, owner, one line;
 * Recommended and Installed tags) for every profile in your sources, one "All sources" menu that
 * also holds Add source, and search across sources. A card opens its preview: what it runs, its
 * agents and skills, View files, and Install (or Uninstall when it is installed). Nothing is
 * downloaded to list or preview a profile.
 */
export function BrowseProfilesView({ notify }: { notify: (text: string) => void }) {
  const catalog = useProfileCatalogStore(state => state.catalog);
  const loading = useProfileCatalogStore(state => state.loading);
  const refreshing = useProfileCatalogStore(state => state.refreshing);
  const error = useProfileCatalogStore(state => state.error);
  const query = useProfileCatalogStore(state => state.query);
  const source = useProfileCatalogStore(state => state.source);
  const selected = useProfileCatalogStore(state => state.selected);
  const close = useProfileCatalogStore(state => state.close);
  const load = useProfileCatalogStore(state => state.load);
  const select = useProfileCatalogStore(state => state.select);
  const setQuery = useProfileCatalogStore(state => state.setQuery);
  const [adding, setAdding] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const cards = useMemo(() => visibleProfiles(catalog, query, source), [catalog, query, source]);
  const preview = catalog?.profiles.find(profile => profile.ref === selected);
  // A selected profile that went (its source removed) closes its preview.
  useEffect(() => { if (selected && catalog && !preview) select(null); }, [catalog, preview, select, selected]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="profiles-browse">
      <div className="flex h-[50px] shrink-0 items-center gap-2 border-b border-border-primary px-4">
        <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[13px] text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive" data-testid="profiles-browse-back" onClick={close}>
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />Profiles
        </button>
        <h1 className="shrink-0 whitespace-nowrap text-[15px] font-semibold">Browse profiles</h1>
        <span className="flex-1" />
        <label className="relative flex min-w-0 max-w-[280px] flex-1 items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-text-tertiary" aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search all sources"
            aria-label="Search all sources"
            data-testid="profiles-browse-search"
            className="h-[30px] w-full rounded-[7px] border border-border-primary bg-surface-primary pl-8 pr-2 text-[13px] text-text-primary placeholder:text-text-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"
          />
        </label>
        <SourcesMenu catalog={catalog} onAdd={() => setAdding(true)} notify={notify} />
        <button type="button" className={TODOS_HEADER_BUTTON} title="List every source again" aria-label="Refresh" data-testid="profiles-browse-refresh" disabled={refreshing} onClick={() => { void load(true); }}>
          <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} aria-hidden="true" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1040px] px-6 py-5">
            {error && <p role="alert" className="mb-4 text-[13px] text-status-error">{error}</p>}
            {/* One line per problem: GitHub's rate limit reads the same for every GitHub source (QA F-4). */}
            {sourceProblems(catalog, source).map(problem => (
              <p key={problem} className="mb-2 text-[12px] text-status-warning" data-testid="profiles-browse-source-error">{problem}</p>
            ))}
            {!catalog && loading && <p className="text-[13px] text-text-tertiary">Listing your sources…</p>}
            {catalog && !cards.length && (
              <p className="text-[13px] text-text-secondary">{query ? `No profiles match “${query}”.` : 'No profiles in your sources yet. Use All sources › Add source to add one.'}</p>
            )}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3" role="list" aria-label="Profiles in your sources">
              {cards.map(profile => (
                <CatalogCard key={profile.ref} profile={profile} owner={catalog?.sources.find(entry => entry.key === profile.source)?.owner ?? ''} selected={profile.ref === selected} onSelect={() => select(profile.ref === selected ? null : profile.ref)} />
              ))}
            </div>
            {catalog && <p className="mt-5 text-[12px] text-text-tertiary">{refreshedLine(catalog.sources)}</p>}
          </div>
        </div>
        {preview && catalog && <CatalogPreview key={preview.ref} profile={preview} catalog={catalog} onClose={() => select(null)} notify={notify} />}
      </div>
      {catalog && <CatalogFooter catalog={catalog} />}
      {adding && <AddSourceDialog onClose={() => setAdding(false)} notify={notify} />}
    </div>
  );
}

function CatalogFooter({ catalog }: { catalog: ProfileCatalog }) {
  const { listed, github } = catalogFooter(catalog);
  return (
    <div className="flex h-8 shrink-0 items-center justify-between gap-3 border-t border-border-primary px-4 text-[12px] text-text-tertiary" data-testid="profiles-browse-footer">
      <span className="truncate">{listed}</span>
      <span className="truncate">{github}</span>
    </div>
  );
}

/** One "All sources ▾" menu: show one source or all, remove a source you added, and Add source. */
function SourcesMenu({ catalog, onAdd, notify }: { catalog: ProfileCatalog | null; onAdd: () => void; notify: (text: string) => void }) {
  const source = useProfileCatalogStore(state => state.source);
  const setSource = useProfileCatalogStore(state => state.setSource);
  const removeSource = useProfileCatalogStore(state => state.removeSource);
  const current = catalog?.sources.find(entry => entry.key === source);
  const kindNote = (entry: ProfileCatalogSource) => (entry.kind === 'pane' ? 'ships with Pane' : entry.kind === 'added' ? 'added by you' : entry.kind === 'installed' ? 'you installed from it' : undefined);
  const items: DropdownItem[] = [
    { id: 'all', label: 'All sources', onClick: () => setSource('all') },
    ...(catalog?.sources ?? []).map((entry): DropdownItem => ({
      id: entry.key,
      label: entry.label,
      description: kindNote(entry),
      onClick: () => setSource(entry.key),
      trailing: entry.kind === 'added' ? (
        <button
          type="button"
          className="rounded p-0.5 text-text-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"
          title={`Remove ${entry.label}. Profiles you installed from it stay.`}
          aria-label={`Remove source ${entry.label}`}
          data-testid={`profiles-browse-remove-${entry.label}`}
          onClick={event => {
            event.stopPropagation();
            removeSource(entry.key).then(() => notify(`Removed ${entry.label}. Profiles you installed from it stay, with update checks.`), caught => notify(caught instanceof Error ? caught.message : String(caught)));
          }}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : undefined,
    })),
  ];
  return (
    <Dropdown
      trigger={(
        <button type="button" className={TODOS_HEADER_BUTTON} data-testid="profiles-browse-sources">
          {current?.label ?? 'All sources'}<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
      items={items}
      // Add source is an action, not a source to pick, so it sits below the choices as a plain item (QA F-2).
      footer={({ close }) => (
        <DropdownMenuItem role="menuitem" icon={Plus} label="Add source…" data-testid="profiles-browse-add-source" onClick={() => { close(); onAdd(); }} />
      )}
      selectedId={source}
      selectedMark="check"
      position="bottom-right"
      width="lg"
      menuLabel="Sources"
    />
  );
}

export function CatalogCard({ profile, owner, selected, onSelect }: { profile: ProfileCatalogProfile; owner: string; selected: boolean; onSelect: () => void }) {
  return (
    <div role="listitem" className="flex min-w-0">
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      data-testid={`profiles-browse-card-${profile.ref}`}
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-2xl bg-surface-primary p-4 text-left shadow-sm ring-1 ring-border-primary transition-colors hover:ring-border-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive',
        'flex-1',
        selected && 'ring-2 ring-interactive',
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <ProfileAvatar profileRef={profile.ref} picture={catalogPicture(profile)} size={36} />
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-medium text-text-primary">{catalogTitle(profile)}</span>
          <span className="block truncate text-[12px] text-text-tertiary">{owner}</span>
        </span>
      </span>
      <span className="line-clamp-1 text-[13px] text-text-secondary">{profile.description ?? ' '}</span>
      <span className="flex h-5 items-center gap-1.5">
        {profile.recommended && !profile.installed && <span className="text-[12px] font-medium text-interactive">Recommended</span>}
        {profile.installed && <span className="inline-flex items-center gap-1 text-[12px] text-text-secondary"><Check className="h-3 w-3" aria-hidden="true" />Installed</span>}
      </span>
    </button>
    </div>
  );
}

/** The preview (R12, R13): what it runs, agents, skills, View files, and Install or Uninstall. */
function CatalogPreview({ profile, catalog, onClose, notify }: { profile: ProfileCatalogProfile; catalog: ProfileCatalog; onClose: () => void; notify: (text: string) => void }) {
  const install = useProfileCatalogStore(state => state.install);
  const busy = useProfileCatalogStore(state => state.busy);
  const overview = useProfilesStore(state => state.overview);
  const [uninstalling, setUninstalling] = useState<UninstallTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = catalog.sources.find(entry => entry.key === profile.source);
  const plugin = catalog.plugins.find(entry => entry.name === profile.plugin);
  const kept = catalog.removedForks.find(fork => fork.plugin === profile.plugin);
  const working = busy === profile.ref;
  const runs = runsAs(profile);
  const action = previewAction(profile, plugin, kept);
  // The whole plugin (P-12): in the preview's overflow menu, for an installed plugin that isn't Pane's own.
  const pluginTarget = plugin?.installedVersion !== undefined ? uninstallTargetFor(overview, profile.plugin) : undefined;

  const run = async (restore?: boolean) => {
    setError(null);
    try {
      // Exactly the plugin this preview shows: main refuses a fetch whose folder differs from it.
      const options: ProfileInstallOptions = {};
      const expect = installExpect(catalog, profile);
      if (expect) options.expect = expect;
      if (restore) options.restore = true;
      const result = await install(profile.ref, options);
      notify(`Installed ${catalogTitle(profile)}${result.restored ? ' with your edits' : ''}. Pick it in New, or start a Session from its page.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const installing = plugin?.installedVersion !== undefined && !profile.installed
    ? (plugin.installedVersion === plugin.version
      ? `${profile.plugin} is already installed, so this shows the ${catalogTitle(profile)} profile from it. Nothing is downloaded.`
      : `${profile.plugin} is already installed, so this adds the ${catalogTitle(profile)} profile from the version you have (${plugin.installedVersion}). Its newer copy (${plugin.version}) comes with Update.`)
    : undefined;

  return (
    <aside className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-l border-border-primary bg-bg-primary" aria-label={`${catalogTitle(profile)} preview`} data-testid="profiles-browse-preview">
      <div className="flex items-start gap-3 p-5 pb-3">
        <ProfileAvatar profileRef={profile.ref} picture={catalogPicture(profile)} size={44} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold text-text-primary">{catalogTitle(profile)}</h2>
          <p className="truncate text-[12px] text-text-tertiary">by {source?.owner ?? profile.plugin}{plugin?.version ? ` · ${profile.plugin} ${plugin.version}` : ''}</p>
        </div>
        {pluginTarget && !pluginTarget.bundled && (
          <Dropdown
            trigger={(
              <button type="button" className="rounded p-1 text-text-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive" aria-label={`More for ${profile.plugin}`} data-testid="profiles-browse-more">
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            items={[{
              id: 'uninstall-plugin',
              label: `Uninstall ${profile.plugin}…`,
              description: `${pluginTarget.shown.length} installed ${pluginTarget.shown.length === 1 ? 'profile' : 'profiles'}`,
              icon: Trash2,
              variant: 'danger',
              onClick: () => setUninstalling(pluginTarget),
            }]}
            position="bottom-right"
            width="md"
            menuLabel={`More for ${profile.plugin}`}
          />
        )}
        <button type="button" className="rounded p-1 text-text-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive" aria-label="Close preview" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="space-y-4 px-5 pb-5 text-[13px]">
        {profile.description && <p className="text-text-secondary">{profile.description}</p>}
        {source?.kind === 'added' && <p className="text-[12px] text-text-tertiary">From a source you added: its instructions run in your agents.</p>}
        <PreviewSection title="What it runs">
          <p className="text-text-primary">{runs ? <>Main agent <span className="text-text-secondary">{runs}</span></> : <span className="text-text-tertiary">Pane couldn't read its main agent.</span>}</p>
          {profile.variants && <p className="mt-1 text-[12px] text-text-tertiary">Runs on {profile.variants.join(' or ')}</p>}
        </PreviewSection>
        {profile.agents.length > 0 && (
          <PreviewSection title="Agents">
            <Chips names={profile.agents.map(agent => agent.alias)} />
          </PreviewSection>
        )}
        {profile.skills.length > 0 && (
          <PreviewSection title="Skills">
            <Chips names={profile.skills} />
          </PreviewSection>
        )}
        {profile.photoRefused && <p className="text-[12px] text-text-tertiary">Its photo isn't shown: {profile.photoRefused}.</p>}
        {installing && <p className="text-[12px] text-text-secondary" data-testid="profiles-browse-installing-adds">{installing}</p>}
        {kept && !plugin?.installedVersion && <p className="text-[12px] text-text-secondary">You uninstalled {profile.plugin} with edits of yours; Pane keeps them until {new Date(kept.expiresAt).toLocaleDateString()}.</p>}
        {error && <p role="alert" className="text-[12px] text-status-error">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {profile.filesUrl && (
            <button type="button" className="inline-flex items-center gap-1 text-[13px] text-interactive hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive" data-testid="profiles-browse-view-files" onClick={() => { void openLink(profile.filesUrl ?? '', undefined); }}>
              View files<ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
          <span className="flex-1" />
          {action === 'uninstall' ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={working}
              data-testid="profiles-browse-uninstall"
              onClick={() => {
                const target = uninstallTargetFor(overview, profile.ref);
                if (target) setUninstalling(target);
                else notify(`${catalogTitle(profile)} isn't in your Profiles list any more. Refresh Browse profiles.`);
              }}
            >
              Uninstall
            </Button>
          ) : action === 'restore' ? (
            <>
              <Button type="button" variant="secondary" size="sm" disabled={working} onClick={() => { void run(false); }} data-testid="profiles-browse-install-fresh">Install without edits</Button>
              <Button type="button" size="sm" disabled={working} onClick={() => { void run(true); }} data-testid="profiles-browse-install-restore">{working ? 'Installing…' : 'Install with my edits'}</Button>
            </>
          ) : (
            <Button type="button" size="sm" className="min-w-[88px]" disabled={working} onClick={() => { void run(); }} data-testid="profiles-browse-install">{working ? 'Installing…' : 'Install'}</Button>
          )}
        </div>
      </div>
      {uninstalling && <UninstallProfileDialog target={uninstalling} onClose={() => setUninstalling(null)} onDone={notify} />}
    </aside>
  );
}

function PreviewSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">{title}</h3>
      {children}
    </section>
  );
}

function Chips({ names }: { names: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {names.map(name => <span key={name} className="rounded-full bg-surface-secondary px-2 py-0.5 text-[12px] text-text-secondary">{name}</span>)}
    </div>
  );
}

/** Add source (P-13, R17): look the repository up, show what was found, and add it only then. */
function AddSourceDialog({ onClose, notify }: { onClose: () => void; notify: (text: string) => void }) {
  const lookup = useProfileCatalogStore(state => state.lookup);
  const addSource = useProfileCatalogStore(state => state.addSource);
  const [input, setInput] = useState('');
  const [found, setFound] = useState<{ input: string; lookup: ProfileSourceLookup } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const current = found && found.input === input.trim() ? found.lookup : null;
  const text = current ? lookupText(current) : null;

  const look = async () => {
    const asked = input.trim();
    if (!asked) return;
    setBusy(true);
    setError(null);
    try { setFound({ input: asked, lookup: await lookup(asked) }); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(false); }
  };
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await addSource(input.trim());
      if (result.kind === 'found') {
        notify(`Added ${result.label}. Its profiles are in Browse profiles; nothing installs until you press Install.`);
        onClose();
        return;
      }
      setFound({ input: input.trim(), lookup: result });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} size="md" ariaLabel="Add a source" initialFocusRef={inputRef}>
      <form className="p-5" data-testid="profiles-add-source" onSubmit={event => { event.preventDefault(); void (text?.canAdd ? add() : look()); }}>
        <h3 className="mb-1 text-lg font-medium text-text-primary">Add a source</h3>
        <p className="mb-3 text-[13px] text-text-secondary">A GitHub repository URL, owner/repo, or a link to a folder in one. Pane reads its file list through GitHub (as you, when gh is signed in) and lists its plugins before adding anything.</p>
        <label className="mb-1 block text-[12px] text-text-tertiary" htmlFor="profiles-add-source-input">GitHub repository URL</label>
        <input
          id="profiles-add-source-input"
          ref={inputRef}
          value={input}
          onChange={event => setInput(event.target.value)}
          placeholder="https://github.com/acme/agent-plugins"
          spellCheck={false}
          data-testid="profiles-add-source-input"
          className="h-9 w-full rounded-lg border border-border-primary bg-surface-primary px-3 text-[13px] text-text-primary placeholder:text-text-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"
        />
        {text && <p role={text.tone === 'problem' ? 'alert' : 'status'} data-testid="profiles-add-source-result" className={cn('mt-3 text-[13px]', text.tone === 'found' ? 'text-text-primary' : 'text-status-warning')}>{text.text}</p>}
        {current?.kind === 'found' && <p className="mt-2 text-[12px] text-text-tertiary">Pane lists them in Browse profiles without downloading anything. Nothing installs until you press Install. The source syncs to your other computers.</p>}
        {current?.kind === 'not-found' && !current.signedIn && <p className="mt-2 text-[12px] text-text-tertiary">Not signed in? Pane can only see public repositories. Sign in with gh (gh auth login) and it reads private ones you can open.</p>}
        {error && <p role="alert" className="mt-3 text-[13px] text-status-error">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          {current?.kind !== 'found' && <Button type="submit" variant="secondary" disabled={busy || !input.trim()} data-testid="profiles-add-source-look">{busy ? 'Looking…' : current ? 'Try again' : 'Look up'}</Button>}
          {/* Add stays off until a look-up of exactly this address found plugins. */}
          <Button type={text?.canAdd ? 'submit' : 'button'} disabled={busy || !text?.canAdd} data-testid="profiles-add-source-add">{busy && text?.canAdd ? 'Adding…' : 'Add source'}</Button>
        </div>
      </form>
    </Modal>
  );
}
