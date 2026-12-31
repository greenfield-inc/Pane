import { boundary, decodeBoundary } from '../validation/boundaryDecoder';
import type { BoundarySchema, JsonValue } from '../validation/boundaryDecoder';
export type {
  PanePermissionInput,
  PanePermissionRequest,
  PanePermissionResponse,
  PanePermissionResolvedEvent,
} from './permissions';

/**
 * The Pane and tab whose agent sent a request, as runpane reads them from its environment
 * (PANE_SESSION_ID, PANE_PANEL_ID). Absent for Pane's own UI. Used to refuse what an agent
 * may not do, such as closing another tab's approval; never to grant anything.
 */
export interface PaneDaemonCaller {
  paneId?: string;
  panelId?: string;
}

export interface PaneDaemonRequestFrame {
  type: 'request';
  id: number;
  channel: string;
  args: JsonValue[];
  /** Older runpane builds leave it out. */
  caller?: PaneDaemonCaller;
}

export interface PaneDaemonSuccessResponseFrame {
  type: 'response';
  id: number;
  ok: true;
  result?: JsonValue;
}

/** What happened and why in `message`; the step to take in `next`. See shared/paneError.ts. */
export interface PaneDaemonError {
  message: string;
  code?: string;
  next?: string;
}

export interface PaneDaemonErrorResponseFrame {
  type: 'response';
  id: number;
  ok: false;
  error: PaneDaemonError;
}

export interface PaneDaemonEventFrame {
  type: 'event';
  channel: string;
  args: JsonValue[];
}

export type PaneDaemonResponseFrame =
  | PaneDaemonSuccessResponseFrame
  | PaneDaemonErrorResponseFrame;

export type PaneDaemonFrame =
  | PaneDaemonRequestFrame
  | PaneDaemonResponseFrame
  | PaneDaemonEventFrame;

const requestFrameSchema: BoundarySchema<PaneDaemonRequestFrame> = boundary.object({
  type: boundary.literal('request'),
  id: boundary.number,
  channel: boundary.string,
  args: boundary.array(boundary.json),
  caller: boundary.optional(boundary.object({
    paneId: boundary.optional(boundary.string),
    panelId: boundary.optional(boundary.string),
  })),
});
const responseFrameSchema: BoundarySchema<PaneDaemonResponseFrame> = boundary.union(
  boundary.object({
    type: boundary.literal('response'),
    id: boundary.number,
    ok: boundary.literal(true),
    result: boundary.optional(boundary.json),
  }),
  boundary.object({
    type: boundary.literal('response'),
    id: boundary.number,
    ok: boundary.literal(false),
    error: boundary.object({
      message: boundary.string,
      code: boundary.optional(boundary.string),
      next: boundary.optional(boundary.string),
    }),
  }),
);
const eventFrameSchema: BoundarySchema<PaneDaemonEventFrame> = boundary.object({
  type: boundary.literal('event'),
  channel: boundary.string,
  args: boundary.array(boundary.json),
});
const daemonFrameSchema: BoundarySchema<PaneDaemonFrame> = boundary.union(
  requestFrameSchema,
  responseFrameSchema,
  eventFrameSchema,
);

export const DAEMON_OWNED_CHANNEL_PREFIXES = [
  'accounts:',
  'agent-messages:',
  'agent-usage:',
  // Only `autopilot:read-doc` and `autopilot:doc-preview` are left: linked files, named for older phones and machines.
  'autopilot:',
  'folders:',
  'logs:',
  'todos:',
  'mobile:',
  'notes:',
  'mission-control:',
  'panels:',
  'pane-chat:',
  'agent-chat:',
  'chat-tab:',
  'devices:',
  'browser:',
  'ports:',
  'orchestration-sessions:',
  'projects:',
  'relay:',
  'prompts:',
  // Profile sync between your computers (T-63 PR 6).
  'profile-sync:',
  'resource-monitor:',
  'runpane:',
  'session-groups:',
  'session-import:',
  'sessions:',
  'ssh-hosts:',
  'ssh:route-',
  'computers:',
  'terminal:',
  'usage:',
  'voice:',
] as const;

export const DAEMON_OWNED_EXACT_CHANNELS = [
  'archive:get-progress',
  'archive:retry-cleanup',
  'archive:dismiss-completed',
  'git:cancel-status-for-project',
  'git:clone-repo',
  'git:commit',
  'git:execute-project',
  'git:file-status',
  'git:get-github-remote',
  'git:identity',
  'git:set-identity',
  'remote:pwa-affordances',
  'remote:host-settings:get',
  'remote:host-settings:update',
  'remote:settings:update',
  'credentials:shared:get',
  'credentials:shared:apply',
  'notify:switch:get',
  'notify:switch:apply',
  'experimental:switches:get',
  'experimental:switches:apply',
  // A desktop pushes, ends and lists secret leases on the machines it saved.
  'secrets:lease:push',
  'secrets:lease:end',
  'secrets:lease:list',
  'git:restore',
  'git:revert',
  'permission:getPending',
  'permission:respond',
  'notify:remote-snapshot',
  'notify:remote-command',
  // A Session on another computer types an owed answer into one of this computer's tabs.
  'notify:type-into-tab',
  'notify:summary-page',
  // The original of an image an approval's page shows shrunk (D-680).
  'notify:page-image',
  // A picture sent with a comment on an approval; nothing on the host changes.
  'notify:comment-image',
  // Another local page a link in an approval's page names; nothing on the host changes.
  'notify:linked-page',
  'file:copy',
  'file:delete',
  'file:duplicate',
  'file:exists',
  'file:getPath',
  'file:preview-list',
  'file:list',
  'file:move',
  'file:read',
  'file:read-binary',
  'file:download',
  'file:read-project',
  'file:readAtRevision',
  'file:rename',
  'file:resolveAbsolutePath',
  'file:search',
  'file:write',
  'file:close-kept',
  'file:write-binary',
  'file:write-project',
] as const;

export const ELECTRON_ADAPTER_ONLY_CHANNELS = [
  'app:consume-unclean-shutdown',
  'file:showInFolder',
  'sessions:open-ide',
  'terminal:clipboard-paste-image',
] as const;

const ELECTRON_ADAPTER_ONLY_CHANNEL_SET = new Set<string>(ELECTRON_ADAPTER_ONLY_CHANNELS);

/**
 * Settings about this computer itself: phone access, linking, saved computers and SSH routes. The desktop
 * answers them on this computer even while switched to another one; the commands refuse remote callers.
 * `relay:client:` commands are the ones other computers call, so they are not among them.
 */
const THIS_COMPUTER_CHANNEL_PREFIXES = ['relay:', 'computers:', 'ssh:route-'] as const;

export function runsOnThisComputer(channel: string): boolean {
  return THIS_COMPUTER_CHANNEL_PREFIXES.some((prefix) => channel.startsWith(prefix)) && !channel.startsWith('relay:client:');
}

export function isDaemonOwnedChannel(channel: string): boolean {
  if (ELECTRON_ADAPTER_ONLY_CHANNEL_SET.has(channel)) {
    return false;
  }

  if (DAEMON_OWNED_EXACT_CHANNELS.some((ownedChannel) => ownedChannel === channel)) {
    return true;
  }

  return DAEMON_OWNED_CHANNEL_PREFIXES.some((prefix) => channel.startsWith(prefix));
}

export function isPaneDaemonRequestFrame(frame: JsonValue): boolean {
  return matchesSchema(frame, requestFrameSchema);
}

export function isPaneDaemonResponseFrame(frame: JsonValue): boolean {
  return matchesSchema(frame, responseFrameSchema);
}

export function isPaneDaemonEventFrame(frame: JsonValue): boolean {
  return matchesSchema(frame, eventFrameSchema);
}

export function isPaneDaemonFrame(frame: JsonValue): boolean {
  return matchesSchema(frame, daemonFrameSchema);
}

export function parsePaneDaemonFrame(frame: JsonValue): PaneDaemonFrame {
  return decodeBoundary(frame, daemonFrameSchema);
}

function matchesSchema<Value>(frame: JsonValue, schema: BoundarySchema<Value>): boolean {
  try {
    decodeBoundary(frame, schema);
    return true;
  } catch {
    return false;
  }
}
