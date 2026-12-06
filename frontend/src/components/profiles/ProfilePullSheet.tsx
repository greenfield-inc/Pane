import { useEffect, useState } from 'react';
import type { PluginProposal, PluginProposeResult, PluginPullPreview, PluginPullResolution, PluginUpstream } from '../../../../shared/types/pluginPull';
import type { ProfilePlugin } from '../../../../shared/types/profileEditor';
import { useProfilesStore, type UpstreamState } from '../../stores/profilesStore';
import { cn } from '../../utils/cn';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { QUIET_TEXT_CONTROL } from './profileFork';
import { choicesFor, diffLines, fileStatusLabel, isResolved, openConflicts, plural, resolvedText, sourceName, unsavedLine, upstreamKind, upstreamLine, withChosenFiles } from './profilePull';

/**
 * Pull from source and Propose changes (T-164 rev 2, P-14; sheets R9 and R10; simplified design
 * state 7): the opened fork's card about its source, the pull sheet, and the pull request sheet.
 * Nothing merges until Pull is pressed, and Propose changes never changes your copy.
 */

const INPUT = 'w-full rounded-md border border-border-primary bg-surface-primary px-2.5 text-[13px] text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive';
const PILL = 'inline-flex h-7 shrink-0 items-center rounded-full bg-text-primary px-3 text-[12.5px] font-medium text-surface-primary hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive disabled:opacity-50';

/**
 * The card under the opened fork's header (state 7): "N new changes in <source>" with Review
 * changes; after a pull, Undo pull; once your copy matches the source, Go back to the original.
 * Reads the source once when the fork opens; a source it can't reach is one quiet line.
 */
export function UpstreamCard({ plugin, onReview, onGoBack, notify }: { plugin: ProfilePlugin; onReview: () => void; onGoBack: () => void; notify: (text: string) => void }) {
  const upstream = useProfilesStore(state => state.upstream[plugin.name]);
  const loadUpstream = useProfilesStore(state => state.loadUpstream);
  const undoPull = useProfilesStore(state => state.undoPull);
  const unsaved = useProfilesStore(state => Object.keys(state.drafts).filter(key => key.startsWith(`${plugin.name}/`)).length);
  const [undoing, setUndoing] = useState(false);
  // Read the source each time the fork opens: it may have moved since the card last showed (QA F-2).
  useEffect(() => {
    void loadUpstream(plugin.name);
  }, [loadUpstream, plugin.name]);

  const undo = async () => {
    if (undoing) return;
    setUndoing(true);
    try {
      await undoPull(plugin.name);
      notify(`${plugin.name} is back to how it was before the pull.`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUndoing(false);
    }
  };

  return <UpstreamCardContent plugin={plugin.name} upstream={upstream} undoing={undoing} unsaved={unsaved} onReview={onReview} onGoBack={onGoBack} onUndo={() => { void undo(); }} onRetry={() => { void loadUpstream(plugin.name); }} />;
}

/** The card's words and buttons, apart from the store. Nothing to say: nothing shows. */
export function UpstreamCardContent({ plugin, upstream, undoing, unsaved, onReview, onGoBack, onUndo, onRetry }: {
  plugin: string;
  upstream: UpstreamState | undefined;
  undoing: boolean;
  /** Unsaved edits in the plugin: Undo pull waits for them, as Pull does. */
  unsaved: number;
  onReview: () => void;
  onGoBack: () => void;
  onUndo: () => void;
  onRetry: () => void;
}) {
  if (upstream?.state === 'error') {
    return (
      <p className="mx-4 mt-2 text-[12px] text-text-tertiary" data-testid="profiles-upstream-error">
        Couldn’t check the source: {upstream.error}{' '}
        <button type="button" className={QUIET_TEXT_CONTROL} onClick={onRetry}>Check again</button>
      </p>
    );
  }
  const value: PluginUpstream | undefined = upstream?.value;
  if (!value) return null;
  const line = upstreamLine(value);
  const kind = upstreamKind(value);
  if (!line || !kind) return null;
  return (
    <section className="mx-4 mt-3 flex items-center gap-3 rounded-2xl bg-surface-secondary px-4 py-3 shadow-sm" data-testid="profiles-upstream" data-kind={kind} aria-label="Source">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-text-primary" data-testid="profiles-upstream-line">{line}</p>
        <p className="truncate text-[12px] text-text-secondary">
          {kind === 'changes' && 'Nothing changes until you pull them in.'}
          {kind === 'pulled' && 'Undo pull puts every file back as it was, until you save again.'}
          {kind === 'matches' && 'Nothing of yours is left in it, so going back to the original loses nothing.'}
          {kind !== 'pulled' && value.lastPull && ` You can still undo your last pull (${plural(value.lastPull.changes, 'change')}).`}
        </p>
        {value.lastPull && unsaved > 0 && <p className="truncate text-[12px] text-text-tertiary" data-testid="profiles-undo-needs">{unsavedLine(plugin, unsaved)}</p>}
      </div>
      {kind === 'changes' && <button type="button" className={PILL} data-testid="profiles-review-changes" onClick={onReview}>Review changes</button>}
      {value.lastPull && <button type="button" className={QUIET_TEXT_CONTROL} data-testid="profiles-undo-pull" disabled={undoing || unsaved > 0} onClick={onUndo}>{undoing ? 'Undoing…' : 'Undo pull'}</button>}
      {kind === 'matches' && <button type="button" className={PILL} data-testid="profiles-upstream-go-back" onClick={onGoBack}>Go back to the original</button>}
    </section>
  );
}

/** A unified diff, its added and removed lines in the status colours. */
function DiffView({ diff }: { diff: string }) {
  const lines = diffLines(diff);
  if (!lines.length) return <p className="p-4 text-[12.5px] text-text-secondary">A binary file: no line-by-line view.</p>;
  return (
    <pre className="min-h-0 overflow-auto p-3 font-mono text-[12px] leading-[1.55]" data-testid="profiles-pull-diff">
      {lines.map((line, index) => (
        <div key={`${index}:${line.text}`} className={cn('whitespace-pre-wrap break-words px-1', line.kind === 'add' && 'bg-status-success/10 text-status-success', line.kind === 'remove' && 'bg-status-error/10 text-status-error', line.kind === 'hunk' && 'text-text-tertiary')}>{line.text || ' '}</div>
      ))}
    </pre>
  );
}

/**
 * The pull sheet (R9): opens Review changes, lists every file the source changed and how it
 * merges, and for each conflict offers Keep mine, Take source, Keep both or Edit result. Pull stays
 * off until each conflict has a choice, and while the plugin has unsaved edits.
 */
export function PullSheet({ plugin, onClose, notify }: { plugin: ProfilePlugin; onClose: () => void; notify: (text: string) => void }) {
  const previewPull = useProfilesStore(state => state.previewPull);
  const pull = useProfilesStore(state => state.pull);
  const unsaved = useProfilesStore(state => Object.keys(state.drafts).filter(key => key.startsWith(`${plugin.name}/`)).length);
  const [preview, setPreview] = useState<PluginPullPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [resolutions, setResolutions] = useState<Record<string, PluginPullResolution>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    previewPull(plugin.name).then(
      next => {
        if (!live) return;
        setPreview(next);
        // A conflict first: it is what needs you.
        const first = next.files.findIndex(file => file.status === 'conflict');
        setSelected(first < 0 ? 0 : first);
      },
      cause => { if (live) setError(cause instanceof Error ? cause.message : String(cause)); },
    );
    return () => { live = false; };
  }, [plugin.name, previewPull]);

  const run = async () => {
    if (!preview || busy) return;
    setBusy(true);
    setError(null);
    try {
      await pull(plugin.name, preview.target, Object.values(resolutions));
      notify(`Pulled ${plural(preview.changes, 'change')} from ${sourceName(preview)} into ${plugin.name}. Undo pull is in the opened profile.`);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} size="xl" ariaLabel={`Pull from source into ${plugin.name}`}>
      <PullSheetContent plugin={plugin.name} preview={preview} error={error} busy={busy} unsaved={unsaved} selected={selected} resolutions={resolutions}
        onSelect={setSelected} onResolve={resolution => setResolutions(current => ({ ...current, [resolution.path]: resolution }))}
        onCancel={onClose} onPull={() => { void run(); }} />
    </Modal>
  );
}

/** The pull sheet's content, apart from the dialog and the store. */
export function PullSheetContent({ plugin, preview, error, busy, unsaved, selected, resolutions, onSelect, onResolve, onCancel, onPull }: {
  plugin: string;
  preview: PluginPullPreview | null;
  error: string | null;
  busy: boolean;
  unsaved: number;
  selected: number;
  resolutions: Record<string, PluginPullResolution>;
  onSelect: (index: number) => void;
  onResolve: (resolution: PluginPullResolution) => void;
  onCancel: () => void;
  onPull: () => void;
}) {
  if (!preview) {
    return (
      <div className="p-6 pt-2" data-testid="profiles-pull-sheet">
        <h3 className="mb-3 text-lg font-medium text-text-primary">Pull from source</h3>
        {error ? <p role="alert" className="text-[12.5px] text-status-error">{error}</p> : <p className="text-[13px] text-text-secondary">Reading the source…</p>}
        <div className="mt-5 flex justify-end"><Button type="button" variant="secondary" onClick={onCancel}>Close</Button></div>
      </div>
    );
  }
  const open = openConflicts(preview, resolutions);
  const file = preview.files[selected] ?? preview.files[0];
  const blocked = open.length > 0 || unsaved > 0;
  return (
    <div className="flex max-h-[80vh] flex-col p-6 pt-2" data-testid="profiles-pull-sheet">
      <h3 className="mb-1 text-lg font-medium text-text-primary">{plugin}: pull {plural(preview.changes, 'change')} from {sourceName(preview)}</h3>
      <p className="mb-3 text-[12.5px] text-text-secondary">
        {preview.kind === 'bundle' ? `${preview.from} → ${preview.to}` : `${preview.source} ${preview.from} → ${preview.to}`}.
        {' '}Only when you ask: Pane never pulls into a plugin you manage. Your {plural(preview.yours, 'changed file')} stay yours; a conflict shows both sides. Undo pull puts everything back.
      </p>
      <div className="flex min-h-[320px] flex-1 overflow-hidden rounded-xl border border-border-primary">
        <ul className="w-[260px] shrink-0 overflow-auto border-r border-border-primary py-1" aria-label={`Files · ${preview.files.length}`}>
          {preview.files.map((entry, index) => {
            const resolved = entry.status === 'conflict' && isResolved(resolutions[entry.path]);
            return (
              <li key={entry.path}>
                <button type="button" data-testid={`profiles-pull-file-${entry.path}`} data-status={entry.status} aria-current={entry === file}
                  onClick={() => onSelect(index)}
                  className={cn('flex w-full flex-col px-3 py-1.5 text-left hover:bg-surface-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive', entry === file && 'bg-surface-tertiary')}>
                  <span className="truncate font-mono text-[12px] text-text-primary">{entry.path}</span>
                  <span className={cn('text-[11.5px]', entry.status === 'conflict' && !resolved ? 'text-status-warning' : 'text-text-tertiary')}>{fileStatusLabel(entry, resolved)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex min-w-0 flex-1 flex-col">
          {file && <div className="border-b border-border-primary px-3 py-1.5 font-mono text-[12px] text-text-secondary">{file.path}</div>}
          {file?.conflict ? <ConflictView file={file} resolution={resolutions[file.path]} onResolve={onResolve} /> : file ? <DiffView diff={file.diff} /> : null}
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-[12.5px] text-status-error">{error}</p>}
      <div className="mt-4 flex items-center gap-3">
        <p className="flex-1 text-[12.5px] text-text-secondary" data-testid="profiles-pull-needs">
          {unsaved > 0 ? unsavedLine(plugin, unsaved) : open.length ? `${plural(open.length, 'file')} ${open.length === 1 ? 'needs' : 'need'} you before you can pull.` : ''}
        </p>
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="button" disabled={blocked || busy} data-testid="profiles-pull-confirm" onClick={onPull}>{busy ? 'Pulling…' : `Pull ${plural(preview.changes, 'change')}`}</Button>
      </div>
    </div>
  );
}

/** One conflict: both sides, and the result of the choice (Edit result is a text box starting from Git's merge). */
function ConflictView({ file, resolution, onResolve }: { file: PluginPullPreview['files'][number]; resolution: PluginPullResolution | undefined; onResolve: (resolution: PluginPullResolution) => void }) {
  const conflict = file.conflict;
  if (!conflict) return null;
  const text = resolvedText(file, resolution);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="profiles-pull-conflict">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border-primary px-3 py-2" role="radiogroup" aria-label="Resolve the conflict">
        {choicesFor(file).map(({ choice, label }) => (
          <button key={choice} type="button" role="radio" aria-checked={resolution?.choice === choice} data-testid={`profiles-pull-choice-${choice}`}
            onClick={() => onResolve(choice === 'edit' ? { path: file.path, choice, content: resolution?.choice === 'edit' ? resolution.content : conflict.merged } : { path: file.path, choice })}
            className={cn('h-7 rounded-full px-3 text-[12.5px] focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive', resolution?.choice === choice ? 'bg-text-primary text-surface-primary' : 'bg-surface-tertiary text-text-primary hover:bg-surface-hover')}>
            {label}
          </button>
        ))}
      </div>
      {resolution?.choice === 'edit' ? (
        <textarea aria-label={`Edit the result for ${file.path}`} data-testid="profiles-pull-edit" spellCheck={false}
          value={resolution.content ?? ''} onChange={event => onResolve({ path: file.path, choice: 'edit', content: event.target.value })}
          className={cn(INPUT, 'min-h-0 flex-1 resize-none rounded-none border-0 p-3 font-mono text-[12px] leading-[1.55]')} />
      ) : resolution ? (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[12px] leading-[1.55] text-text-primary" data-testid="profiles-pull-result">
          {text === null ? 'The file is removed.' : text}
        </pre>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-border-primary overflow-hidden">
          <ConflictSide label="Yours" text={conflict.mine} />
          <ConflictSide label="The source’s" text={conflict.source} />
        </div>
      )}
      {resolution?.choice === 'edit' && !isResolved(resolution) && (
        <p className="border-t border-border-primary px-3 py-1.5 text-[12px] text-status-warning">Remove the conflict markers (&lt;&lt;&lt;&lt;&lt;&lt;&lt;, =======, &gt;&gt;&gt;&gt;&gt;&gt;&gt;) to finish.</p>
      )}
    </div>
  );
}

function ConflictSide({ label, text }: { label: string; text: string | null }) {
  return (
    <div className="flex min-h-0 flex-col">
      <div className="px-3 py-1 text-[11.5px] uppercase tracking-wide text-text-tertiary">{label}</div>
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-3 pb-3 font-mono text-[12px] leading-[1.55] text-text-primary">{text === null ? 'Removed.' : text}</pre>
    </div>
  );
}

/**
 * Propose changes (R10): prefilled from your changes; choose files. One button runs gh: your
 * GitHub copy of the source if you have none, a branch, the pull request. Signed out, Pane saves a
 * patch and opens GitHub's compare page. Your copy in Pane doesn't change.
 */
function openUrl(url: string): void {
  void window.electronAPI?.openExternal?.(url);
}

export function ProposeSheet({ plugin, onClose, notify }: { plugin: ProfilePlugin; onClose: () => void; notify: (text: string) => void }) {
  const load = useProfilesStore(state => state.proposal);
  const propose = useProfilesStore(state => state.propose);
  const [proposal, setProposal] = useState<PluginProposal | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PluginProposeResult | null>(null);

  useEffect(() => {
    let live = true;
    load(plugin.name).then(
      next => {
        if (!live) return;
        setProposal(next);
        setTitle(next.title);
        setBody(next.body);
        setChosen(new Set(next.files.map(file => file.path)));
      },
      cause => { if (live) setError(cause instanceof Error ? cause.message : String(cause)); },
    );
    return () => { live = false; };
  }, [plugin.name, load]);

  const run = async () => {
    if (!proposal || busy) return;
    setBusy(true);
    setError(null);
    try {
      const done = await propose(plugin.name, { title: title.trim(), body, files: proposal.files.flatMap(file => chosen.has(file.path) ? [file.path] : []) });
      setResult(done);
      notify(done.kind === 'pull-request' ? `Opened a pull request to ${proposal.repository}.` : `Saved a patch for ${proposal.repository} and opened GitHub’s compare page.`);
      setBusy(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} size="lg" ariaLabel={`Propose changes to ${proposal?.repository ?? 'the source'}`}>
      <ProposeSheetContent proposal={proposal} title={title} body={body} chosen={chosen} error={error} busy={busy} result={result}
        onTitle={setTitle} onBody={setBody}
        onToggle={file => {
          const next = new Set(chosen);
          if (next.has(file)) next.delete(file);
          else next.add(file);
          // Pane's own title and description follow the chosen files; yours stay as you wrote them.
          if (proposal) {
            const text = withChosenFiles(proposal, chosen, next, { title, body });
            setTitle(text.title);
            setBody(text.body);
          }
          setChosen(next);
        }}
        onCancel={onClose} onPropose={() => { void run(); }} onOpen={openUrl} />
    </Modal>
  );
}

/** The Propose changes sheet's content, apart from the dialog and the store. */
export function ProposeSheetContent({ proposal, title, body, chosen, error, busy, result, onTitle, onBody, onToggle, onCancel, onPropose, onOpen }: {
  proposal: PluginProposal | null;
  title: string;
  body: string;
  chosen: Set<string>;
  error: string | null;
  busy: boolean;
  result: PluginProposeResult | null;
  onTitle: (title: string) => void;
  onBody: (body: string) => void;
  onToggle: (file: string) => void;
  onCancel: () => void;
  onPropose: () => void;
  onOpen: (url: string) => void;
}) {
  if (result) {
    return (
      <div className="p-6 pt-2" data-testid="profiles-propose-sheet" data-result={result.kind}>
        <h3 className="mb-3 text-lg font-medium text-text-primary">{result.kind === 'pull-request' ? 'Pull request opened' : 'Patch saved'}</h3>
        {result.kind === 'pull-request' ? (
          <p className="text-[13px] text-text-primary">Your changes are on branch <span className="font-mono">{result.branch}</span>. Your copy in Pane didn’t change.</p>
        ) : (
          <p className="text-[13px] text-text-primary">The patch is in <span className="break-all font-mono">{result.file}</span>, and GitHub’s compare page is open: sign in there, or send the patch to the source’s author. Your copy in Pane didn’t change.</p>
        )}
        <div className="mt-5 flex justify-end gap-3">
          {result.kind === 'pull-request'
            ? <Button type="button" variant="secondary" data-testid="profiles-propose-open" onClick={() => onOpen(result.url)}>Open on GitHub</Button>
            : <Button type="button" variant="secondary" onClick={() => onOpen(result.compareUrl)}>Open the compare page</Button>}
          <Button type="button" onClick={onCancel}>Done</Button>
        </div>
      </div>
    );
  }
  if (!proposal) {
    return (
      <div className="p-6 pt-2" data-testid="profiles-propose-sheet">
        <h3 className="mb-3 text-lg font-medium text-text-primary">Propose changes</h3>
        {error ? <p role="alert" className="text-[12.5px] text-status-error">{error}</p> : <p className="text-[13px] text-text-secondary">Reading your changes…</p>}
        <div className="mt-5 flex justify-end"><Button type="button" variant="secondary" onClick={onCancel}>Close</Button></div>
      </div>
    );
  }
  const count = proposal.files.filter(file => chosen.has(file.path)).length;
  return (
    <div className="p-6 pt-2" data-testid="profiles-propose-sheet">
      <h3 className="mb-3 text-lg font-medium text-text-primary">Propose your changes to {proposal.repository}</h3>
      {proposal.files.length === 0 ? (
        <p className="mb-3 text-[13px] text-text-secondary" data-testid="profiles-propose-nothing">You haven’t changed anything since your copy’s base, so there’s nothing to propose.</p>
      ) : (
        <>
          <label className="mb-1 block text-[12px] text-text-secondary" htmlFor="profiles-propose-title">Title</label>
          <input id="profiles-propose-title" data-testid="profiles-propose-title" value={title} onChange={event => onTitle(event.target.value)} className={cn(INPUT, 'mb-3 h-8')} />
          <label className="mb-1 block text-[12px] text-text-secondary" htmlFor="profiles-propose-body">What changed and why</label>
          <textarea id="profiles-propose-body" data-testid="profiles-propose-body" value={body} onChange={event => onBody(event.target.value)} rows={4} className={cn(INPUT, 'mb-3 py-2')} />
          <fieldset className="mb-3">
            <legend className="mb-1 text-[12px] text-text-secondary">Files · {count} of {proposal.files.length}</legend>
            <ul className="max-h-[180px] overflow-auto rounded-md border border-border-primary">
              {proposal.files.map(file => (
                <li key={file.path} className="flex items-center gap-2 px-2.5 py-1 text-[12.5px]">
                  <input type="checkbox" id={`profiles-propose-file-${file.path}`} data-testid={`profiles-propose-file-${file.path}`} checked={chosen.has(file.path)} onChange={() => onToggle(file.path)} />
                  <label htmlFor={`profiles-propose-file-${file.path}`} className="min-w-0 flex-1 truncate font-mono text-text-primary">{file.path}</label>
                  <span className="shrink-0 font-mono text-[11.5px] text-status-success">+{file.added}</span>
                  <span className="shrink-0 font-mono text-[11.5px] text-status-error">−{file.removed}</span>
                </li>
              ))}
            </ul>
          </fieldset>
        </>
      )}
      <p className="mb-3 text-[12.5px] text-text-secondary">
        Pane uses your GitHub sign-in (gh): it makes your GitHub copy of {proposal.repository} if you don’t have one, pushes a branch{proposal.path ? ` with your changes under ${proposal.path}/` : ''}, and opens the pull request. Your copy in Pane doesn’t change. Not signed in? Pane saves a patch and opens GitHub’s compare page instead.
      </p>
      {error && <p role="alert" className="mb-3 text-[12.5px] text-status-error">{error}</p>}
      <div className="mt-4 flex items-center gap-3">
        <p className="flex-1 text-[12.5px] text-text-secondary" data-testid="profiles-propose-account">
          {proposal.signedIn ? `Signed in to GitHub${proposal.account ? ` as ${proposal.account}` : ''}` : 'Not signed in to GitHub (gh auth login)'}
        </p>
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="button" data-testid="profiles-propose-confirm" disabled={busy || count === 0 || !title.trim()} onClick={onPropose}>
          {busy ? (proposal.signedIn ? 'Opening…' : 'Saving…') : proposal.signedIn ? 'Open pull request' : 'Save patch'}
        </Button>
      </div>
    </div>
  );
}
