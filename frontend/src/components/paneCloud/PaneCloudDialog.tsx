import { useRef, useState } from 'react';
import { boundary } from '../../../../shared/validation/boundaryDecoder';
import { changeCloud, cloudAnswer, useOrganizationName, usePaneCloudStore, type PaneCloudQuestion } from '../../stores/paneCloudStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { answerFromMachine } from '../../utils/machineRowActions';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';

/** What Pane says before Sessions start being saved, and offers once they stop. One at a time, for every way that happens. */
export function PaneCloudDialog() {
  const question = usePaneCloudStore(state => state.question);
  if (!question) return null;
  return question.kind === 'save' ? <SaveQuestion question={question} /> : <StoppedNote question={question} />;
}

type Of<Kind> = Extract<PaneCloudQuestion, { kind: Kind }>;
const TEXT = 'mt-2 text-[14px] leading-relaxed text-text-secondary';

function Names({ names, label = 'Sessions' }: { names: string[]; label?: string }) {
  if (names.length < 2) return null;
  return (
    <ul aria-label={label} className="mt-3 max-h-48 overflow-y-auto rounded-md border border-border-primary px-3 py-2 text-[14px] leading-relaxed text-text-primary">
      {names.map((name, index) => <li key={index} className="truncate">{name}</li>)}
    </ul>
  );
}

const which = (names: string[]) => names.length === 1 ? `“${names[0]}”` : `${names.length} Sessions`;

function SaveQuestion({ question: { ask, what, answer } }: { question: Of<'save'> }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const to = useOrganizationName()(ask.organization);
  const names = ask.sessions.map(session => session.name);
  const out = ask.out ?? [];
  const them = names.length === 1 && what.is !== 'rule' ? 'it' : 'them';
  const title = what.is === 'rule' ? `Save ${what.group}’s Sessions to ${to}?` : `Save ${which(names)} to ${to}?`;
  return (
    <Modal isOpen onClose={() => answer(false)} className="max-w-[460px] p-6" showCloseButton={false} ariaLabel={title} initialFocusRef={cancel}>
      <h2 aria-hidden="true" className="text-[16px] font-semibold text-text-primary">{title}</h2>
      <p className={TEXT}>
        Everyone in {to}, now or later, will be able to read {them}: the conversations, the workers’ too, the files, and Agent Farm’s record of each launch, which names this computer, your user name, folders and the agent’s account email. Agents in Sessions saved to {to} can search {them} too.
      </p>
      <p className={TEXT}>
        {names.length > 0 && 'Everything said before is included. '}An older conversation resumed there is saved from its start.
      </p>
      {names.length === 1 && what.is === 'rule' && <p className={TEXT}>This starts with “{names[0]}”.</p>}
      {names.length > 1 && <p className={TEXT}>These start being saved{names.some(name => name.endsWith(' (archived)')) ? ', archived ones once restored' : ' now'}:</p>}
      <Names names={names} />
      {out.length === 1 && <p className={TEXT}>“{out[0].name}” stays out: {out[0].reason}.</p>}
      {out.length > 1 && <p className={TEXT}>These stay out:</p>}
      <Names label="Sessions that stay out" names={out.map(({ name, reason }) => `${name}: ${reason}`)} />
      {what.is === 'rule' && <p className={TEXT}>It also counts for Sessions you start here later. Your other computers ask you before they save theirs.</p>}
      {what.is === 'start' && <p className={TEXT}>Your rules save {names.length === 1 ? 'it' : 'them'} from this computer. Nothing is sent before you say yes. To leave one out, choose Not now and move it to a group that isn’t saved.</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button ref={cancel} type="button" variant="ghost" onClick={() => answer(false)}>{what.is === 'start' ? 'Not now' : 'Cancel'}</Button>
        <Button type="button" onClick={() => answer(true)}>{what.is === 'move' ? 'Move and save' : `Save to ${to}`}</Button>
      </div>
    </Modal>
  );
}

function StoppedNote({ question: { sessions } }: { question: Of<'stopped'> }) {
  const keep = useRef<HTMLButtonElement>(null);
  const nameOf = useOrganizationName();
  const [left, setLeft] = useState(sessions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const to = [...new Set(sessions.map(session => nameOf(session.organization)))].join(' and ');
  const names = left.map(session => session.name);
  const title = `${which(names)} ${names.length === 1 ? 'is' : 'are'} no longer saved to ${to}`;
  const close = () => usePaneCloudStore.setState({ question: null });
  const keepIt = () => {
    close();
    const here = left.filter(session => !session.machineId).map(session => session.id);
    // Pane offers it again if this doesn't arrive.
    void changeCloud({ kind: 'keep', sessions: here }).catch(() => undefined);
  };
  const deleteSaved = async () => {
    setBusy(true);
    setError(null);
    const results = await Promise.allSettled(left.map(async ({ id, machineId, organization }) => {
      const failed = machineId
        ? (await answerFromMachine(machineId, { type: 'delete-saved', sessionId: id, organization }, boundary.object({ data: boundary.array(boundary.string) }))).data
        : await cloudAnswer(window.electronAPI?.paneCloud?.deleteSaved([id], organization));
      if (failed.length > 0) throw new Error(`Try again. If you are no longer in ${nameOf(organization)}, ask someone who is.`);
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (!failure) { close(); return; }
    setLeft(left.filter((_, index) => results[index].status === 'rejected'));
    setError(`Not deleted: others can still read it. ${ipcErrorMessage(failure.reason, 'Pane did not say why.')}`);
    setBusy(false);
  };
  return (
    <Modal isOpen onClose={keepIt} className="max-w-[460px] p-6" showCloseButton={false} ariaLabel={title} initialFocusRef={keep}>
      <h2 aria-hidden="true" className="text-[16px] font-semibold text-text-primary">{title}</h2>
      <p className={TEXT}>What was saved until now stays there, and everyone in {to} can still read it. You can delete it for everyone.</p>
      <Names names={names} />
      {error && <p role="alert" className="mt-2 text-[14px] text-status-error">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="danger" loading={busy} loadingText="Deleting…" onClick={() => void deleteSaved()}>Delete what was saved</Button>
        <Button ref={keep} type="button" variant="secondary" disabled={busy} onClick={keepIt}>Keep it</Button>
      </div>
    </Modal>
  );
}
