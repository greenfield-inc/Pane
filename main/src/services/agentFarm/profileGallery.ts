import { mkdirSync, readFileSync, watch } from 'fs';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema } from '../../../../shared/validation/boundaryDecoder';
import {
  GALLERY_PROFILE,
  galleryInstalledSchema,
  galleryPageSchema,
  galleryPreviewSchema,
  gallerySearchSchema,
  type GalleryInstalled,
  type GalleryListed,
  type GalleryPage,
  type GalleryPreview,
  type GalleryState,
} from '../../../../shared/types/profileGallery';
import { parseVisible } from '../../../../shared/visibleText';
import { agentFarmConfigRoot, bundledAgentFarm, bundledAgentFarmProcess, runAgentFarm, type AgentFarmRunner, type BundledAgentFarm } from './bundledAgentFarm';
import { agentFarmReason } from './profileEditor';

const REGISTRY_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
/** Agent Farm writes a receipt in more than one step. */
const SETTLE_MS = 500;

const settingsSchema = boundary.object({ registry: boundary.object({ url: boundary.nonEmptyString }) });
const stderrSchema = boundary.object({ stderr: boundary.string });

export interface ProfileGalleryOptions {
  paneDir: string;
  /** Something was installed, updated, pinned or removed. */
  onChanged?: () => void;
  run?: AgentFarmRunner;
  bundle?: BundledAgentFarm;
}

/**
 * The profile gallery on this computer. The registry's public answers are read only to browse; the bundled
 * Agent Farm does and decides everything else. A version that can do anything new needs the person's yes:
 * `accept` takes only the fingerprint `preview` last showed for that profile, and Agent Farm then installs
 * exactly that version. Only the window's own channels (ipc/profiles.ts) and a guarded card
 * (galleryCards.ts) reach it.
 */
export class ProfileGallery {
  private readonly root: string;
  private readonly previewed = new Map<string, string>();

  constructor(private readonly options: ProfileGalleryOptions) {
    this.root = agentFarmConfigRoot(options.paneDir);
  }

  /** The registry's address, or undefined: there is no gallery then. */
  private address(): string | undefined {
    try { return decodeOptionalBoundary(JSON.parse(readFileSync(path.join(this.root, 'settings.json'), 'utf8')), settingsSchema)?.registry.url.replace(/\/+$/, ''); }
    catch { return undefined; }
  }

  async state(): Promise<GalleryState> {
    if (!this.address()) return { on: false, installed: [] };
    try { return { on: true, installed: await this.installed() }; }
    catch (error) { return { on: true, installed: [], error: error instanceof PaneError ? error.message : reasonOf(error) }; }
  }

  async search(query: string, offset: number): Promise<GalleryListed[]> {
    const { profiles } = await this.read(`search?q=${encodeURIComponent(query)}&offset=${Math.max(0, Math.trunc(offset))}`, gallerySearchSchema);
    return profiles.filter(item => GALLERY_PROFILE.test(item.profile));
  }

  async page(profile: string): Promise<GalleryPage> {
    const page = await this.read(`profiles/${checked(profile)}`, galleryPageSchema);
    return { ...page, versions: page.versions.filter(version => version.live_at !== null) };
  }

  /** Downloads and checks the newest version and says all it can do; installs nothing. */
  async preview(profile: string): Promise<GalleryPreview> {
    const preview = decodeBoundary(JSON.parse(await this.agentFarm(['subscribe', checked(profile), '--preview', '--json'])), galleryPreviewSchema);
    this.previewed.set(profile, preview.fingerprint);
    return preview;
  }

  /** The person's yes to the version `preview` showed them. */
  async accept(command: 'install' | 'subscribe' | 'update', profile: string, fingerprint: string): Promise<void> {
    if (this.previewed.get(checked(profile)) !== fingerprint) {
      throw new PaneError('GALLERY_NOT_SHOWN', `That isn't the version of ${profile} Pane showed, so nothing was installed.`, 'Open the profile again and read what it can do.');
    }
    await this.run(command, profile, fingerprint);
  }

  /** The person's yes on an approval card, to the version the card named. */
  async acceptUpdate(profile: string, fingerprint: string): Promise<void> {
    const waiting = (await this.installed()).find(item => item.profile === profile)?.waiting;
    try { await this.run('update', profile, fingerprint); }
    catch (error) {
      // Agent Farm takes only the newest version, which a launch may not have found yet.
      const newest = await this.page(profile).then(page => page.current_version, () => null);
      if (!waiting || !newest || newest === waiting.version) throw error;
      throw new PaneError('GALLERY_NEWER', `${newest} of ${profile} is out, so ${waiting.version} was not installed.`, 'Open it in Profiles to read what it can do and accept it.');
    }
  }

  async change(command: 'pin' | 'unpin' | 'remove', profile: string): Promise<void> {
    await this.agentFarm([command, checked(profile)]);
    this.options.onChanged?.();
  }

  /** What an agent is asked to do about files that both the update and the person changed. */
  async mergeRequest(profile: string): Promise<string> {
    // Agent Farm refuses the update and leaves the merge folder; it starts one again if files changed since.
    await this.agentFarm(['update', checked(profile)]).then(() => this.options.onChanged?.(), () => undefined);
    const waiting = (await this.installed()).find(item => item.profile === profile)?.waiting;
    if (!waiting?.clashes.length) throw new PaneError('GALLERY_NOTHING_TO_MERGE', `${profile} has nothing to merge any more.`, 'Open the profile again to see where it stands.');
    return `Merge my profile update of ${profile}, following ${waiting.merge}`;
  }

  /** With a registry set, calls `onChange` when something installed changed, here or in a launch's own update check. */
  watch(onChange: () => void): () => void {
    const folder = path.join(this.root, '.plugins');
    let timer: NodeJS.Timeout | undefined;
    const failed = (reason: string) => console.warn(`[Gallery] Pane isn't watching ${folder} (${reason}), so an update that waits shows at its next start.`);
    try {
      mkdirSync(folder, { recursive: true });
      const watcher = watch(folder, { persistent: false }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => { if (this.address()) onChange(); }, SETTLE_MS);
      });
      watcher.on('error', error => failed(reasonOf(error)));
      return () => { clearTimeout(timer); watcher.close(); };
    } catch (error) {
      failed(reasonOf(error));
      return () => undefined;
    }
  }

  private async installed(): Promise<GalleryInstalled[]> {
    return decodeBoundary(JSON.parse(await this.agentFarm(['installed', '--json'])), galleryInstalledSchema).profiles;
  }

  private async run(command: 'install' | 'subscribe' | 'update', profile: string, fingerprint: string): Promise<void> {
    const waiting = (await this.installed()).find(item => item.profile === checked(profile))?.waiting;
    const merged = waiting?.merged && waiting.fingerprint === fingerprint;
    await this.agentFarm(merged ? ['update', profile, '--merged', '--accept', fingerprint] : [command, profile, '--accept', fingerprint]);
    this.options.onChanged?.();
  }

  private async agentFarm(args: string[]): Promise<string> {
    const bundle = this.options.bundle ?? bundledAgentFarm();
    if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it has no gallery.', 'Reinstall Pane from runpane.com.');
    try { return await (this.options.run ?? runAgentFarm)(bundledAgentFarmProcess(bundle, args, this.root)); }
    catch (error) {
      const reason = agentFarmReason({ stderr: decodeOptionalBoundary(error, stderrSchema)?.stderr ?? '', fallback: reasonOf(error) });
      throw new PaneError('GALLERY_FAILED', `${reason}.`, 'Try again in a moment.');
    }
  }

  private async read<T>(route: string, schema: BoundarySchema<T>): Promise<T> {
    const away = new PaneError('GALLERY_UNREACHABLE', 'Pane can\'t reach the gallery. The profiles you installed keep working.', 'Check your connection, then try again.');
    let text: string;
    try {
      const answer = await fetch(`${this.address()}/v1/${route}`, { redirect: 'error', signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) });
      if (answer.status === 404) throw new PaneError('GALLERY_NOT_FOUND', 'The gallery doesn\'t have that profile.', 'Go back and search for it.');
      if (!answer.ok || !answer.body) throw away;
      const parts: Uint8Array[] = [];
      let size = 0;
      const reader = answer.body.getReader();
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        if ((size += part.value.length) > MAX_ANSWER_BYTES) { void reader.cancel().catch(() => undefined); throw away; }
        parts.push(part.value);
      }
      text = Buffer.concat(parts).toString('utf8');
    } catch (error) {
      throw error instanceof PaneError ? error : away;
    }
    try { return decodeBoundary(parseVisible(text, true), schema); }
    catch { throw new PaneError('GALLERY_UNREADABLE', 'The gallery sent an answer this Pane can\'t read.', 'Update Pane, then try again.'); }
  }
}

function checked(profile: string): string {
  if (!GALLERY_PROFILE.test(profile)) throw new PaneError('GALLERY_NAME_INVALID', 'That isn\'t the name of a gallery profile.', 'Use a name such as @publisher/profile.');
  return profile;
}
