import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, BadgeCheck, Check, ChevronRight, Download, FileCode, Globe, Pin, RefreshCw, Search, Server, ShieldAlert, ShieldOff, Sparkles, SquareTerminal, Zap, type LucideIcon } from 'lucide-react';
import {
  galleryName,
  galleryPageSchema,
  galleryPreviewSchema,
  type GalleryInstalled,
  type GalleryListed,
  type GalleryPage,
  type GalleryPower,
  type GalleryPreview,
  type GalleryWords,
} from '../../../../shared/types/profileGallery';
import { reasonOf } from '../../../../shared/paneError';
import { boundary } from '../../../../shared/validation/boundaryDecoder';
import { useGalleryInstalled, useGalleryStore } from '../../stores/galleryStore';
import { useNavigationStore } from '../../stores/navigationStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { answer, nothing, useProfilesStore } from '../../stores/profilesStore';
import { cn } from '../../utils/cn';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { TODOS_HEADER_BUTTON } from '../todos/todoStyles';
import { lineDiff } from './lineDiff';
import { ProfileAvatar } from './ProfileAvatar';

/**
 * The gallery inside Profiles: profiles other people published. A profile goes by its name and
 * `@publisher/name`; its own title and description sit in a cover, and every word of it is shown as text only.
 */

const NOT_CHECKED = 'No one has checked it for malware.';
const HEADING = 'mb-2 mt-7 text-[12px] font-semibold uppercase tracking-wide text-text-secondary';
const SEARCH_DELAY_MS = 250;

const POWER_ICONS = new Map<string, LucideIcon>([['permission', ShieldOff], ['hook', Zap], ['command', SquareTerminal], ['server', Server], ['script', FileCode], ['website', Globe]]);

/** The avatar a gallery profile has here: its name's initials. */
function GalleryAvatar({ profile, size }: { profile: string; size: number }) {
  const name = profile.split('/')[1];
  return <ProfileAvatar profileRef={`${name}/${name}`} generated size={size} />;
}

/** What the registry says about a profile; `plain` also says when it says nothing. */
function Badges({ featured, verified, plain }: { featured: boolean; verified: boolean; plain?: boolean }) {
  const badge = 'inline-flex h-[20px] shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-medium';
  if (featured) return <span className={cn(badge, 'border-interactive/40 text-interactive')}><Sparkles className="h-3 w-3" aria-hidden="true" />Featured</span>;
  if (verified) return <span className={cn(badge, 'border-status-success/40 text-status-success-on-tint')}><BadgeCheck className="h-3 w-3" aria-hidden="true" />Verified</span>;
  return plain ? <span className={cn(badge, 'border-border-primary text-text-secondary')}>Unreviewed</span> : null;
}

/** The stranger's own title and description, in a box apart from Pane's words. */
function Cover({ profile, title, description, className }: { profile: string; title: string; description?: string; className?: string }) {
  const tone = `var(--color-avatar-${([...profile].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 8) + 1})`;
  const style: CSSProperties = {
    color: `color-mix(in srgb, ${tone} 45%, var(--color-text-primary))`,
    backgroundColor: `color-mix(in srgb, ${tone} 20%, var(--color-surface-primary))`,
  };
  return (
    <div className={cn('flex flex-col justify-end overflow-hidden break-words p-4', className)} style={style} data-testid="gallery-cover">
      <span className="line-clamp-3 text-[16px] font-semibold leading-snug">{title}</span>
      {description && <p className="mt-2 whitespace-pre-wrap text-[13.5px]">{description}</p>}
    </div>
  );
}

function Failed({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div role="alert" className="mt-6 flex items-center gap-3 text-[13px] text-text-primary" data-testid="gallery-error">
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{error}</span>
      <button type="button" className={TODOS_HEADER_BUTTON} onClick={retry}>Try again</button>
    </div>
  );
}

function useInstalledMark(profile: string) {
  return useGalleryInstalled(profile) ? <span className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-status-success-on-tint"><Check className="h-3.5 w-3.5" aria-hidden="true" />Installed</span> : null;
}

function FeaturedCard({ item }: { item: GalleryListed }) {
  const open = useProfilesStore(state => state.openGalleryProfile);
  const installed = useInstalledMark(item.profile);
  return (
    <button type="button" onClick={() => open(item.profile)} data-testid={`gallery-card-${item.profile}`}
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-primary bg-surface-primary text-left hover:border-border-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
      <Cover profile={item.profile} title={item.title} className="h-[104px] w-full" />
      <span className="flex w-full min-w-0 flex-1 flex-col p-3.5">
        <span className="flex items-center gap-2"><span className="truncate text-[13.5px] font-medium">{galleryName(item.profile)}</span><Badges {...item} /></span>
        <span className="truncate text-[12px] text-text-tertiary">{item.profile}</span>
        <span className="mb-2 mt-1.5 line-clamp-2 break-words text-[12.5px] text-text-secondary">{item.description}</span>
        <span className="mt-auto flex items-center justify-between text-[12px] text-text-tertiary">{item.version}{installed}</span>
      </span>
    </button>
  );
}

function GalleryRow({ item }: { item: GalleryListed }) {
  const open = useProfilesStore(state => state.openGalleryProfile);
  const installed = useInstalledMark(item.profile);
  return (
    <button type="button" onClick={() => open(item.profile)} data-testid={`gallery-row-${item.profile}`}
      className="flex w-full items-center gap-3 rounded-lg px-2 py-[7px] text-left hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
      <GalleryAvatar profile={item.profile} size={30} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2"><span className="truncate text-[13.5px] font-medium">{galleryName(item.profile)}</span><Badges {...item} plain /></span>
        <span className="truncate text-[12px] text-text-tertiary">{item.profile}{item.description ? ` · ${item.description}` : ''}</span>
      </span>
      {installed}
      <ChevronRight className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden="true" />
    </button>
  );
}

/** Browse: a search, the featured profiles as cards, then every profile. */
export function GalleryBrowse() {
  const { query, found, more, searchError, search } = useGalleryStore();
  const [typed, setTyped] = useState(query);
  useEffect(() => {
    const timer = window.setTimeout(() => { void search(typed.trim()); }, typed.trim() === query ? 0 : SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- only what is typed starts a search; `query` follows it
  }, [typed, search]);
  const featured = query ? [] : (found ?? []).filter(item => item.featured);
  const rest = (found ?? []).filter(item => query || !item.featured);
  return (
    <div className="mx-auto max-w-[820px] px-6 pb-8 pt-5" data-testid="gallery-browse">
      <label className="flex h-9 items-center gap-2.5 rounded-lg border border-border-primary bg-surface-primary px-3 focus-within:ring-2 focus-within:ring-interactive">
        <Search className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden="true" />
        <input type="text" value={typed} onChange={event => setTyped(event.target.value)} placeholder="Search names and descriptions" aria-label="Search the gallery" autoComplete="off" data-testid="gallery-search"
          className="min-w-0 flex-1 bg-transparent text-[13.5px] text-text-primary placeholder:text-text-tertiary focus:outline-none" />
      </label>
      {searchError && <Failed error={searchError} retry={() => { void search(typed.trim()); }} />}
      {!found && !searchError && <p className="mt-6 text-[13px] text-text-tertiary">Reading the gallery…</p>}
      {featured.length > 0 && (
        <>
          <h2 className="mb-2.5 mt-6 flex items-center gap-1.5 text-[13px] font-semibold"><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Featured</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">{featured.map(item => <FeaturedCard key={item.profile} item={item} />)}</div>
        </>
      )}
      {rest.length > 0 && (
        <>
          <h2 className="mb-1 mt-6 px-2 text-[13px] font-semibold">{query ? 'Found' : 'All profiles'}</h2>
          {rest.map(item => <GalleryRow key={item.profile} item={item} />)}
        </>
      )}
      {found?.length === 0 && !searchError && <p className="mt-6 text-[13px] text-text-secondary">{query ? 'No profiles found.' : 'There are no profiles yet.'}</p>}
      {more && !searchError && <button type="button" className={cn(TODOS_HEADER_BUTTON, 'mx-2 mt-3')} onClick={() => { void search(query, true); }}>Show more</button>}
    </div>
  );
}

/** Agent Farm's words, with the profile's own set apart. */
function Words({ words }: { words: GalleryWords }) {
  return <>{words.map((word, index) => (word instanceof Object ? <span key={index} className="rounded bg-surface-secondary px-1">{word.theirs}</span> : word))}</>;
}

/** Everything a version can do, with each exact command in full. */
function PowerList({ powers, fresh = false }: { powers: GalleryPower[]; fresh?: boolean }) {
  return (
    <ul className={cn('divide-y divide-border-primary rounded-xl border', fresh ? 'border-status-warning/60' : 'border-border-primary')} data-testid={fresh ? 'gallery-powers-new' : 'gallery-powers'}>
      {powers.map((power, index) => {
        const Icon = POWER_ICONS.get(power.kind) ?? ShieldAlert;
        return (
          <li key={index} className="flex gap-3 px-4 py-3">
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', fresh ? 'text-status-warning' : 'text-text-tertiary')} aria-hidden="true" />
            <div className="min-w-0 flex-1 break-words text-[13px]">
              <span className="font-medium"><Words words={power.title} /></span>
              {fresh && <span className="ml-2 text-[10.5px] font-semibold text-status-warning-on-tint">NEW</span>}
              {power.code && <code className="mt-1 block w-fit max-w-full whitespace-pre-wrap break-all rounded-md border border-border-primary bg-surface-secondary px-1.5 py-0.5 font-mono text-[12px]">{power.code}</code>}
              {(power.more || power.file) && <p className="mt-1 text-[12.5px] text-text-secondary">{power.more && <Words words={power.more} />}{power.more && power.file ? ' · ' : ''}{power.file}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const NO_POWERS = <p className="text-[13px] text-text-secondary">Agent Farm found no hooks, commands, servers, scripts, websites or skipped permission prompts in it.</p>;

function Flags({ flags }: { flags: GalleryPreview['flags'] }) {
  if (!flags.length) return null;
  return (
    <>
      <h3 className={HEADING}>Worth a look first</h3>
      <ul className="text-[13px] text-text-secondary">{flags.map((flag, index) => <li key={index} className="break-words">{flag.kind}: <span className="font-mono text-[12px]">{flag.file}:{flag.line}</span></li>)}</ul>
    </>
  );
}

function FileChange({ file, change, before, after }: GalleryPreview['changes'][number]) {
  const lines = (change === 'new' || before !== undefined) && (change === 'removed' || after !== undefined) ? lineDiff(before ?? '', after ?? '') : null;
  const count = (kind: string) => lines?.filter(line => line.kind === kind).length ?? 0;
  return (
    <details className="mb-2 overflow-hidden rounded-xl border border-border-primary" open={change === 'changed'} data-testid={`gallery-change-${file}`}>
      <summary className="flex cursor-pointer items-center gap-2 bg-surface-secondary px-3 py-2 font-mono text-[12px] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive">
        <span className="min-w-0 flex-1 truncate">{file}</span>
        <span className="shrink-0 text-text-secondary">{change === 'changed' ? '' : `${change} · `}{lines ? `+${count('added')} −${count('removed')}` : 'not shown as text'}</span>
      </summary>
      {lines && (
        <pre className="overflow-x-auto py-1 font-mono text-[12px] leading-[1.6]">
          {lines.map((line, index) => (
            <div key={index} className={cn('min-w-fit whitespace-pre px-3', line.kind === 'added' && 'bg-status-success/15', line.kind === 'removed' && 'bg-status-error/15', line.kind === 'gap' && 'text-text-tertiary')}>
              {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : line.kind === 'gap' ? '⋯' : '  '}{line.text}
            </div>
          ))}
        </pre>
      )}
    </details>
  );
}

/** The person's yes to an install: everything the exact version can do, before anything is written. */
function InstallDialog({ command, preview, busy, error, onClose, onYes }: { command: 'install' | 'subscribe'; preview: GalleryPreview; busy: boolean; error: string | null; onClose: () => void; onYes: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const name = galleryName(preview.profile);
  return (
    <Modal isOpen onClose={onClose} size="lg" ariaLabel={command === 'subscribe' ? 'Subscribe' : 'Install a copy'} initialFocusRef={cancel}>
      <div className="flex max-h-[80vh] flex-col p-6 pt-2" data-testid="gallery-install-dialog">
        <h3 className="text-lg font-medium text-text-primary">{command === 'subscribe' ? `Subscribe to ${name} ${preview.version}?` : `Install a copy of ${name} ${preview.version}?`}</h3>
        <p className="mb-3 mt-1 text-[13px] text-text-secondary">
          {preview.profile} can do this on your computer without asking. {NOT_CHECKED}{' '}
          {command === 'subscribe' ? 'It updates by itself a day after a release; an update that can do more waits for you.' : 'It stays as it is until you update it.'}
        </p>
        <div className="min-h-0 flex-1 overflow-y-auto" tabIndex={0} role="region" aria-label="What it can do">
          {preview.fresh.length ? <PowerList powers={preview.fresh} /> : NO_POWERS}
          <Flags flags={preview.flags} />
        </div>
        {error && <p role="alert" className="mt-3 whitespace-pre-wrap break-words text-[12.5px] text-status-error">{error}</p>}
        <div className="mt-4 flex justify-end gap-3">
          <Button ref={cancel} type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={onYes} disabled={busy} data-testid="gallery-install-yes">{busy ? 'Installing…' : command === 'subscribe' ? 'Subscribe' : 'Install a copy'}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Runs a change to an installed profile and reads the state again; the reason it failed shows as a notice. */
export function useGalleryChange(notify: (text: string) => void) {
  const load = useGalleryStore(state => state.load);
  return useCallback(async (change: 'pin' | 'unpin' | 'remove' | 'put-off', profile: string, done: string) => {
    try {
      await answer(window.electronAPI.profiles.galleryChange(change, profile), nothing);
      await load();
      notify(done);
    } catch (error) { notify(`${reasonOf(error)}.`); }
  }, [load, notify]);
}

/** A newer version than the one here: what is new in it, what it changes, and the choice. */
function Update({ installed, preview, busy, accept, notify }: { installed: GalleryInstalled; preview: GalleryPreview; busy: boolean; accept: () => void; notify: (text: string) => void }) {
  const change = useGalleryChange(notify);
  const [asking, setAsking] = useState(false);
  const { version, fresh, changes } = preview;
  const waits = installed.waiting?.fingerprint === preview.fingerprint;
  const clashes = waits && installed.waiting?.merged ? [] : preview.clashes;
  const merge = async () => {
    setAsking(true);
    try {
      const { sessionId } = await answer(window.electronAPI.profiles.galleryMerge(installed.profile), boundary.object({ sessionId: boundary.optional(boundary.nonEmptyString) }));
      if (sessionId) await useOrchestrationSessionStore.getState().select({ sessionId });
      useNavigationStore.getState().navigateToPaneChat();
    } catch (error) {
      notify(`${reasonOf(error)}.`);
      setAsking(false);
    }
  };
  return (
    <section data-testid="gallery-update">
      <h2 className="mt-6 text-[19px] font-semibold">{clashes.length ? `${version} changes files you edited too` : fresh.length ? `${version} can do more, so it waits for you` : `${version} is out`}</h2>
      <p className="mb-3 mt-1 text-[13.5px] text-text-secondary">
        {installed.off === undefined ? `Your ${installed.version} keeps running until you choose.` : `Your ${installed.version} is switched off.`}
        {clashes.length ? ' Your agent can combine both; anything new it can do is asked after that.' : installed.edited.length ? ` Your ${installed.edited.length} edited file${installed.edited.length === 1 ? ' is' : 's are'} kept.` : ''}
      </p>
      {clashes.length > 0 && <ul className="mb-3 font-mono text-[12.5px]" data-testid="gallery-clashes">{clashes.map(file => <li key={file} className="break-all">{file}</li>)}</ul>}
      <div className="flex flex-wrap items-center gap-2">
        {clashes.length > 0
          ? <Button size="sm" onClick={() => { void merge(); }} disabled={asking} data-testid="gallery-merge">{asking ? 'Asking…' : 'Ask my agent to merge'}</Button>
          : <Button size="sm" onClick={accept} disabled={busy} data-testid="gallery-accept">{busy ? 'Updating…' : `${fresh.length ? 'Accept' : 'Update to'} ${version}`}</Button>}
        {waits && <button type="button" className={TODOS_HEADER_BUTTON} data-testid="gallery-not-now" onClick={() => { void change('put-off', installed.profile, `Pane asks again with the version after ${version}.`); }}>Not now</button>}
        {installed.follows && !installed.pinned && installed.off === undefined && (
          <button type="button" className={TODOS_HEADER_BUTTON} data-testid="gallery-pin" onClick={() => { void change('pin', installed.profile, `Pinned to ${installed.version}. No updates until you unpin it.`); }}><Pin className="h-3.5 w-3.5" aria-hidden="true" />Pin {installed.version}</button>
        )}
      </div>
      {fresh.length > 0 && <><h3 className={HEADING}>New or changed</h3><PowerList powers={fresh} fresh /></>}
      <Flags flags={preview.flags} />
      {changes.length > 0 && <><h3 className={HEADING}>Files · {changes.length}</h3>{changes.map(item => <FileChange key={item.file} {...item} />)}</>}
    </section>
  );
}

function Rail({ page }: { page: GalleryPage }) {
  const heading = 'mb-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-text-secondary';
  return (
    <aside className="w-[260px] shrink-0 space-y-6 overflow-y-auto border-l border-border-primary bg-surface-secondary px-4 py-5 text-[12.5px] text-text-secondary" tabIndex={0} aria-label="About this profile">
      <section><h3 className={heading}>Publisher</h3><p className="break-all text-[13px] text-text-primary">@{page.publisher.name}</p></section>
      <section>
        <h3 className={heading}>Label</h3>
        <Badges featured={page.featured} verified={page.publisher.verified} plain />
        <p className="mt-1.5">{page.publisher.verified ? 'The Agent Farm team reads every release before it goes out.' : page.featured ? 'Chosen by the Agent Farm team.' : 'No one at Agent Farm has read it.'}</p>
        <p className="mt-1.5 flex gap-1.5 text-text-primary" data-testid="gallery-not-checked"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-warning" aria-hidden="true" />{NOT_CHECKED}</p>
      </section>
      <section>
        <h3 className={heading}>Versions</h3>
        <ul className="divide-y divide-border-primary border-t border-border-primary">
          {page.versions.map(item => (
            <li key={item.version} className="py-2">
              <span className="flex justify-between"><span className="font-medium text-text-primary">{item.version}</span>{item.live_at && <span>{new Date(item.live_at).toLocaleDateString(undefined, { dateStyle: 'medium' })}</span>}</span>
              {item.status === 'pulled' && <p className="break-words text-status-error">Pulled: {item.pull_reason ?? 'no reason given'}</p>}
              {item.notes && <p className="whitespace-pre-wrap break-words">{item.notes}</p>}
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}

/** A profile's page in the gallery: what it is, what it can do, and installing it, or the update that waits. */
export function GalleryProfilePage({ id, notify }: { id: string; notify: (text: string) => void }) {
  const back = useProfilesStore(state => state.back);
  const open = useProfilesStore(state => state.open);
  const plugin = useProfilesStore(state => state.overview?.plugins.find(item => item.gallery === id));
  const load = useGalleryStore(state => state.load);
  const installed = useGalleryInstalled(id);
  const [page, setPage] = useState<GalleryPage | null>(null);
  const [preview, setPreview] = useState<GalleryPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<'install' | 'subscribe' | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  const here = `${installed?.version ?? ''} ${installed?.off ?? ''} ${installed?.waiting?.fingerprint ?? ''}`;

  useEffect(() => {
    let current = true;
    setError(null);
    setPreview(null);
    const show = <T,>(work: Promise<T>, set: (value: T) => void) => work.then(value => { if (current) set(value); }, cause => { if (current) setError(`${reasonOf(cause)}.`); });
    void show(answer(window.electronAPI.profiles.galleryPage(id), galleryPageSchema), setPage);
    void show(answer(window.electronAPI.profiles.galleryPreview(id), galleryPreviewSchema), setPreview);
    return () => { current = false; };
  }, [id, here, tries]);

  const accept = async (command: 'install' | 'subscribe' | 'update') => {
    if (!preview || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await answer(window.electronAPI.profiles.galleryAccept(command, id, preview.fingerprint), nothing);
      setAsking(null);
      await Promise.all([load(), useProfilesStore.getState().load()]);
      notify(command === 'update' ? `${galleryName(id)} is now ${preview.version}. Sessions using it can reload it.` : command === 'subscribe' ? `Subscribed to ${galleryName(id)}. Start a Session with it from New.` : `Installed a copy of ${galleryName(id)}. Start a Session with it from New.`);
    } catch (cause) { setFailed(`${reasonOf(cause)}.`); }
    setBusy(false);
  };
  const newer = installed && preview && preview.version !== installed.version;

  return (
    <>
      <div className="flex h-[54px] shrink-0 items-center gap-2.5 border-b border-border-primary px-4">
        <button type="button" aria-label="Back" title="Back (Esc)" onClick={back} data-testid="gallery-back"
          className="-ml-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <GalleryAvatar profile={id} size={30} />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="flex items-center gap-2"><h1 className="truncate text-[15px] font-semibold" data-testid="gallery-title">{galleryName(id)}</h1>{page && <Badges featured={page.featured} verified={page.publisher.verified} />}</span>
          <span className="truncate text-[11.5px] text-text-tertiary">{id}{page?.current_version ? ` · ${page.current_version}` : ''} · Gallery</span>
        </span>
        {installed
          ? (
            <>
              <InstalledPill item={installed} />
              {!installed.follows && preview && !newer && <button type="button" className={TODOS_HEADER_BUTTON} disabled={busy} onClick={() => { void accept('subscribe'); }}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Subscribe</button>}
              {plugin?.profiles[0] && <button type="button" className={TODOS_HEADER_BUTTON} data-testid="gallery-open-installed" onClick={() => open(plugin.name, plugin.profiles[0].name)}>Open it</button>}
            </>
          )
          : (
            <>
              <button type="button" className={TODOS_HEADER_BUTTON} disabled={!preview} onClick={() => setAsking('install')} data-testid="gallery-install"><Download className="h-3.5 w-3.5" aria-hidden="true" />Install a copy</button>
              <Button size="sm" disabled={!preview} onClick={() => setAsking('subscribe')} data-testid="gallery-subscribe"><RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Subscribe</Button>
            </>
          )}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto" tabIndex={0} role="region" aria-label={galleryName(id)}>
          <div className="mx-auto max-w-[720px] px-6 pb-10 pt-5">
            {page?.title && <Cover profile={id} title={page.title} description={page.description ?? undefined} className="min-h-[120px] rounded-xl p-6" />}
            {error && <Failed error={error} retry={() => setTries(count => count + 1)} />}
            {failed && !asking && <p role="alert" className="mt-4 whitespace-pre-wrap break-words text-[13px] text-status-error">{failed}</p>}
            {!preview && !error && <p className="mt-6 text-[13px] text-text-tertiary">Checking what it can do…</p>}
            {newer && <Update installed={installed} preview={preview} busy={busy} accept={() => { void accept('update'); }} notify={notify} />}
            {preview && (!newer || preview.kept.length > 0) && (
              <>
                <h3 className={HEADING}>{newer ? 'Unchanged' : 'What it can do'}</h3>
                {!newer && <p className="mb-2.5 text-[13px] text-text-secondary">On your computer, without asking. An update that adds to this list waits for your OK.</p>}
                {preview.fresh.length + preview.kept.length ? <PowerList powers={newer ? preview.kept : [...preview.fresh, ...preview.kept]} /> : NO_POWERS}
                {!newer && <Flags flags={preview.flags} />}
              </>
            )}
          </div>
        </div>
        {page && <Rail page={page} />}
      </div>
      {asking && preview && <InstallDialog command={asking} preview={preview} busy={busy} error={failed} onClose={() => { setAsking(null); setFailed(null); }} onYes={() => { void accept(asking); }} />}
    </>
  );
}

/** How an installed gallery profile stands: subscribed, a copy, pinned, or switched off. */
export function InstalledPill({ item }: { item: GalleryInstalled }) {
  const off = item.off !== undefined;
  return (
    <span className={cn('shrink-0 rounded-full border px-1.5 text-[10.5px]', off ? 'border-status-error text-status-error' : 'border-border-primary text-text-secondary')} data-testid={`gallery-pill-${item.name}`}>
      {off ? 'Switched off' : item.pinned ? `Pinned to ${item.version}` : item.follows ? 'Subscribed' : 'Copy'}
    </span>
  );
}

/** The line under an installed gallery profile's header. */
export function InstalledStrip({ item }: { item: GalleryInstalled }) {
  const open = useProfilesStore(state => state.openGalleryProfile);
  const waits = item.waiting;
  return (
    <div className={cn('flex shrink-0 items-center gap-2 border-b border-border-primary px-4 py-2 text-[12.5px] text-text-secondary', waits ? 'bg-status-warning/10' : 'bg-surface-secondary')} data-testid="gallery-strip">
      {waits ? <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-status-warning" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate">
        {waits
          ? <><span className="font-medium text-text-primary">{waits.version} is waiting for you:</span> it {waits.clashes.length ? 'changes files you edited too' : 'can do more'}. {item.version} keeps running until you choose.</>
          : `${item.profile} · ${item.version} · ${item.pinned ? 'pinned, so it doesn’t update' : item.follows ? 'updates by itself a day after a release' : 'a copy, so it stays as it is until you update it'}`}
      </span>
      {item.edited.length > 0 && <span className="shrink-0" title={item.edited.join('\n')}>You changed {item.edited.length} file{item.edited.length === 1 ? '' : 's'}; updates keep them</span>}
      {waits && <button type="button" className="shrink-0 text-interactive hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive" onClick={() => open(item.profile)} data-testid="gallery-review">Review the update</button>}
    </div>
  );
}

/** Profiles that a pulled version switched off: Agent Farm no longer lists them, so they lead the list here. */
export function SwitchedOff({ notify }: { notify: (text: string) => void }) {
  const items = useGalleryStore(state => state.installed).filter(item => item.off !== undefined);
  const open = useProfilesStore(state => state.openGalleryProfile);
  const change = useGalleryChange(notify);
  if (!items.length) return null;
  return (
    <div className="mx-auto max-w-[820px] px-6 pt-4" role="list" aria-label="Switched off">
      {items.map(item => (
        <div key={item.name} role="listitem" className="flex items-center gap-3 rounded-lg border border-status-error/40 px-3 py-2" data-testid={`gallery-off-${item.name}`}>
          <GalleryAvatar profile={item.profile} size={30} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2"><span className="truncate text-[13.5px] font-medium">{galleryName(item.profile)}</span><InstalledPill item={item} /></span>
            <span className="break-words text-[12px] text-text-secondary">{item.profile} {item.version} was pulled: {item.off}</span>
          </span>
          <button type="button" className={TODOS_HEADER_BUTTON} onClick={() => open(item.profile)}>{item.waiting ? 'Review the update' : 'View in Gallery'}</button>
          <button type="button" className={TODOS_HEADER_BUTTON} onClick={() => { void change('remove', item.profile, `Removed ${galleryName(item.profile)}.`); }}>Remove</button>
        </div>
      ))}
    </div>
  );
}
