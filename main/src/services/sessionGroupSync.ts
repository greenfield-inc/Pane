import type { MachineConnections } from './machineConnections';
import { LOCAL_MACHINE_ID } from '../../../shared/types/machineConnections';
import {
  mergeSessionGroups,
  sessionGroupSchema,
  SESSION_GROUP_CHANNELS,
  SESSION_GROUPS_CHANGED_EVENT,
  type SessionGroup,
} from '../../../shared/types/sessionGroups';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { SessionGroupStore } from './sessionGroups';

const SYNC_DEBOUNCE_MS = 500;
const stateSchema = boundary.object({ success: boundary.literal(true), data: boundary.array(sessionGroupSchema) });

/**
 * Copies Session Groups between this computer and every computer the desktop has saved, over the
 * desktop's one connection to each, as profiles and keys are: it reads every computer's groups,
 * merges them (the newest change to each group wins, a deletion included) and sends the result to
 * any computer that differs. Runs on start, when groups change here, and when a computer
 * (re)connects or reports a change. A computer that can't be reached gets the changes next time.
 */
export class SessionGroupSync {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private pending = false;
  private unsubscribe: (() => void) | null = null;
  private readonly onLocalChange = () => this.request();

  constructor(
    private readonly store: SessionGroupStore,
    private readonly machines: Pick<MachineConnections, 'subscribe' | 'remotes'>,
  ) {}

  start(): void {
    this.store.on('changed', this.onLocalChange);
    this.unsubscribe = this.machines.subscribe(event => {
      if (event.type === 'machines' || event.machineId === LOCAL_MACHINE_ID) return;
      if (event.type === 'resync' || event.channel === SESSION_GROUPS_CHANGED_EVENT) this.request();
    });
    this.request();
  }

  stop(): void {
    this.store.off('changed', this.onLocalChange);
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) clearTimeout(this.timer);
  }

  private request(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, SYNC_DEBOUNCE_MS);
  }

  /** Protected so a test can wait for each sync to end. */
  protected async run(): Promise<void> {
    if (this.running) {
      this.pending = true;
      return;
    }
    this.running = true;
    try {
      const peers = this.machines.remotes();
      if (peers.length === 0) return;
      // A computer too old for groups refuses the channel and is left out.
      const reached = (await Promise.all(peers.map(async peer => {
        try {
          return { peer, groups: decodeBoundary(await peer.invoke(SESSION_GROUP_CHANNELS.state, []), stateSchema).data };
        } catch {
          return null;
        }
      }))).filter(item => item !== null);
      const local = this.store.all();
      const merged = mergeSessionGroups(local, ...reached.map(item => item.groups));
      const fingerprint = (groups: readonly SessionGroup[]) => JSON.stringify(mergeSessionGroups(groups));
      const wanted = fingerprint(merged);
      if (fingerprint(local) !== wanted) this.store.apply(merged);
      await Promise.all(reached.filter(item => fingerprint(item.groups) !== wanted).map(async item => {
        try {
          await item.peer.invoke(SESSION_GROUP_CHANNELS.apply, [{ groups: merged }]);
        } catch (error) {
          console.warn('[Session Groups] A computer did not take the groups; it gets them at the next sync:', error instanceof Error ? error.message : String(error));
        }
      }));
    } catch (error) {
      console.warn('[Session Groups] Sync failed:', error instanceof Error ? error.message : String(error));
    } finally {
      this.running = false;
      if (this.pending) {
        this.pending = false;
        this.request();
      }
    }
  }
}
