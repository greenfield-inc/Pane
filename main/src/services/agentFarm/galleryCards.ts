import { createHash } from 'crypto';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { galleryName, galleryPowerText, type GalleryInstalled } from '../../../../shared/types/profileGallery';
import type { NotifyQuestion } from '../../../../shared/types/notify';
import type { NotifyQueue } from '../notify/notifyQueue';
import type { ProfileGallery } from './profileGallery';

const NOT_NOW = 'Not now';
const MERGE = 'Ask my agent to merge';
const SOURCE = { name: 'Pane', agent: 'Pane' };
/** More than this doesn't fit on a card to read in full, so the card has no Accept and names Profiles. */
const MOST_POWERS = 6;
const MOST_TEXT = 600;

export interface GalleryCardDeps {
  gallery: Pick<ProfileGallery, 'state' | 'acceptUpdate' | 'change' | 'mergeRequest'>;
  queue: () => Pick<NotifyQueue, 'ask' | 'find' | 'withdraw'> | undefined;
  /** The Profiles switch. */
  on: () => boolean;
  /** Each profile's last card the person put off, saved so a restart doesn't ask again. */
  readPutOff: () => Record<string, string>;
  writePutOff: (putOff: Record<string, string>) => void;
  askAgent: (prompt: string) => Promise<void>;
}

type Waiting = GalleryInstalled & { waiting: NonNullable<GalleryInstalled['waiting']> };

/** One card for each version and reason. */
function cardId({ profile, waiting }: Waiting): string {
  const reason = waiting.clashes.length ? 'clash' : waiting.merged ? 'merged' : 'powers';
  return `profile-update-${createHash('sha256').update(`${profile} ${waiting.fingerprint} ${reason}`).digest('hex').slice(0, 24)}`;
}

export function galleryCard({ profile, version, follows, waiting }: Waiting): NotifyQuestion {
  const title = `${galleryName(profile)} ${waiting.version}`;
  const from = `${profile}, ${version} to ${waiting.version}.`;
  const accept = `Accept ${waiting.version}`;
  const pin = follows ? [`Pin ${version}`] : [];
  const card = (rest: Pick<NotifyQuestion, 'title' | 'context'>, choices: string[], guarded?: string): NotifyQuestion =>
    ({ ui: 'options', ...rest, choices: choices.map(label => ({ label })), optionsOnly: true, hardToUndo: true, profileUpdate: guarded ? { accept: guarded } : {} });
  if (waiting.clashes.length) {
    return card({
      title: `${title} changes files you edited too`,
      context: `${from} Nothing was installed; you still have ${version}.\n${waiting.clashes.map(file => `• ${file}`).join('\n')}\nYour agent can combine both. Anything new it can do is asked after that.`,
    }, [MERGE, NOT_NOW, ...pin]);
  }
  const powers = waiting.fresh.map(power => `• ${galleryPowerText(power)}`).join('\n');
  // Only plain keyboard characters have a known width and can't end the quotation.
  if (waiting.fresh.length > MOST_POWERS || powers.length > MOST_TEXT || /[^\x20-\x7e]/.test(JSON.stringify(waiting.fresh))) {
    return card({
      title: `${title} can do more, so it waits for you`,
      context: `${from} It adds or changes ${waiting.fresh.length} ${waiting.fresh.length === 1 ? 'thing' : 'things'} it can do, which can't be shown in full here. To read everything and accept, open it in Profiles on that computer. ${version} keeps running until then.`,
    }, [NOT_NOW, ...pin]);
  }
  return card({
    title: `${title} can do more, so it waits for you`,
    context: `${from} New or changed:\n${powers}\n${version} keeps running until you choose. No one has checked it for malware.`,
  }, [accept, NOT_NOW, ...pin], accept);
}

/**
 * The approval cards for updates that wait: raised when Agent Farm has one written down, taken back when it
 * no longer waits. Agent Farm looks for updates itself, at launches; nothing here has a clock.
 */
export class GalleryCards {
  private readonly listening = new Set<string>();
  private running: Promise<void> | undefined;
  private again = false;

  constructor(private readonly deps: GalleryCardDeps) {}

  /** Brings the cards in line with what waits now. Never throws. */
  refresh(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      do {
        this.again = false;
        await this.bringUpToDate().catch(error => console.warn(`[Gallery] Pane couldn't bring its update cards up to date: ${reasonOf(error)}`));
      } while (this.again);
    })().finally(() => { this.running = undefined; });
    return this.running;
  }

  /** Not now, on the card or in Profiles: this version isn't asked about again. */
  putOff(item: GalleryInstalled): void {
    if (!item.waiting) return;
    const id = cardId({ ...item, waiting: item.waiting });
    this.deps.writePutOff({ ...this.deps.readPutOff(), [item.profile]: id });
    this.deps.queue()?.withdraw(id, 'you chose Not now in Profiles');
  }

  private async bringUpToDate(): Promise<void> {
    const queue = this.deps.queue();
    if (!queue) return;
    const state = this.deps.on() ? await this.deps.gallery.state() : { on: false, installed: [] };
    if (state.error) throw new PaneError('GALLERY_FAILED', state.error, 'Try again in a moment.');
    const wanted = new Map(state.installed.flatMap(item => (item.waiting ? [[cardId({ ...item, waiting: item.waiting }), { ...item, waiting: item.waiting }] as const] : [])));
    for (const id of this.listening) if (!wanted.has(id)) queue.withdraw(id, 'the update no longer waits');
    const putOff = this.deps.readPutOff();
    for (const [id, item] of wanted) {
      if (this.listening.has(id) || putOff[item.profile] === id) continue;
      this.listening.add(id);
      // A restart ended the card from before it; the same id takes its place.
      void queue.ask({ question: galleryCard(item), source: SOURCE, id }).then(async result => {
        if ('answer' in result) await this.act(item, result.answer);
        else if (queue.find(id)?.closed?.by === 'you') this.putOff(item);
      }).catch(error => {
        const newer = error instanceof PaneError && error.code === 'GALLERY_NEWER';
        // This version can't be accepted any more; the next launch finds the newer one and asks about that.
        if (newer) this.putOff(item);
        void queue.ask({ question: { ui: 'info', title: `${item.profile} was not changed`, context: newer ? `${error.message} ${error.next}` : reasonOf(error) }, source: SOURCE });
      }).finally(() => this.listening.delete(id));
    }
  }

  private async act(item: Waiting, answer: string): Promise<void> {
    if (answer === `Accept ${item.waiting.version}`) return this.deps.gallery.acceptUpdate(item.profile, item.waiting.fingerprint);
    if (answer.startsWith('Pin ')) return this.deps.gallery.change('pin', item.profile);
    if (answer === MERGE) await this.deps.askAgent(await this.deps.gallery.mergeRequest(item.profile));
    this.putOff(item);
  }
}
