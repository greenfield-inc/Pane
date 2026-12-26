import type { IpcMain } from 'electron';
import { ownersWindowCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { PaneError, paneErrorText } from '../../../shared/paneError';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import {
  SESSION_GROUP_CHANNELS,
  SESSION_GROUP_IMAGE_MAX_BYTES,
  SESSION_GROUPS_CHANGED_EVENT,
  sessionGroupInputSchema,
  sessionGroupSchema,
  type SessionGroup,
  type SessionGroupIconInput,
  type SessionGroupInput,
} from '../../../shared/types/sessionGroups';
import { paneCloudAskSchema } from '../../../shared/types/paneCloud';
import { sessionGroupStore } from '../services/sessionGroups';
import { paneCloud } from '../services/paneCloud/host';
import { PaneCloudAskError, type PaneCloud } from '../services/paneCloud/paneCloud';
import { getAppDirectory } from '../utils/appDirectory';
import { getPaneEventSink } from '../core/runtime';

const ICON_SIZE = 256;

const selectorSchema = boundary.object({ group: boundary.nonEmptyString });
const reorderSchema = boundary.object({ ids: boundary.array(boundary.nonEmptyString) });
/** The questions the person said yes to: what this starts saving to Pane Cloud. */
const yes = boundary.optional(boundary.array(paneCloudAskSchema));
const deleteSchema = boundary.object({ group: boundary.nonEmptyString, yes });
const assignSchema = boundary.object({ sessionIds: boundary.array(boundary.nonEmptyString), group: boundary.nullable(boundary.nonEmptyString), yes });
const applySchema = boundary.object({ groups: boundary.array(sessionGroupSchema) });

/**
 * Session Groups' channels (docs/SESSIONS.md, "Session Groups"), for the desktop, the phone, runpane
 * and the other computers' sync. Each answers `{ success, data }` or `{ success: false, error }`.
 */
export function registerSessionGroupHandlers(ipcMain: IpcMain, services: AppServices, commandRegistry: PaneCommandRegistry, cloud: () => Pick<PaneCloud, 'ruleForNewGroup' | 'refuseUnaskedMove' | 'refuseUnaskedDelete' | 'answer'> | undefined = paneCloud): void {
  const store = sessionGroupStore(getAppDirectory());
  store.on('changed', () => getPaneEventSink().send(SESSION_GROUPS_CHANGED_EVENT));
  // Turning the switch on or off shows or hides the groups on paired phones too.
  let enabled = services.configManager.getConfig().sessionGroupsEnabled === true;
  services.configManager.on('config-updated', (config: { sessionGroupsEnabled?: boolean }) => {
    if ((config.sessionGroupsEnabled === true) === enabled) return;
    enabled = config.sessionGroupsEnabled === true;
    getPaneEventSink().send(SESSION_GROUPS_CHANGED_EVENT);
  });
  const manager = () => {
    if (!services.orchestrationSessionManager) throw new PaneError('ERR_SESSIONS_UNAVAILABLE', 'Sessions are not available in this Pane yet.', 'Wait for Pane to finish starting, then try again.');
    return services.orchestrationSessionManager;
  };
  const register = (channel: string, handler: (...args: PaneCommandValue[]) => GroupAnswer | Promise<GroupAnswer>) => {
    commandRegistry.register(channel, async (...args: PaneCommandValue[]) => safely(async () => handler(...args)));
    commandRegistry.bindChannel(ipcMain, channel);
  };

  register(SESSION_GROUP_CHANNELS.list, () => store.list());
  register(SESSION_GROUP_CHANNELS.enabled, () => services.configManager.getConfig().sessionGroupsEnabled === true);
  register(SESSION_GROUP_CHANNELS.state, () => store.all());
  register(SESSION_GROUP_CHANNELS.apply, value => {
    store.apply(decodeBoundary(value, applySchema).groups);
    return store.all();
  });
  register(SESSION_GROUP_CHANNELS.create, value => store.create(normalizeInput(decodeBoundary(value, sessionGroupInputSchema)), cloud()?.ruleForNewGroup()));
  register(SESSION_GROUP_CHANNELS.update, (selector, value) => store.update(decodeBoundary(selector, selectorSchema).group, normalizeInput(decodeBoundary(value, sessionGroupInputSchema))));
  register(SESSION_GROUP_CHANNELS.delete, async selector => {
    const request = decodeBoundary(selector, deleteSchema);
    const starting = cloud()?.refuseUnaskedDelete(store.get(request.group).id, ownersWindowCaller() ? request.yes : undefined) ?? [];
    const group = store.delete(request.group);
    // Its Sessions stay, in no group.
    const sessionIds = await manager().clearGroup(group.id);
    cloud()?.answer(starting, true);
    return { group, sessionIds };
  });
  register(SESSION_GROUP_CHANNELS.reorder, value => store.reorder(decodeBoundary(value, reorderSchema).ids));
  register(SESSION_GROUP_CHANNELS.assign, async value => {
    const { sessionIds, group, yes: said } = decodeBoundary(value, assignSchema);
    const target = group === null ? null : store.get(group);
    const ids = await Promise.all(sessionIds.map(async id => (await manager().get({ sessionId: id })).id));
    const starting = cloud()?.refuseUnaskedMove(ids, target?.id ?? null, ownersWindowCaller() ? said : undefined) ?? [];
    const moved = await manager().assignGroup(ids, target?.id ?? null);
    cloud()?.answer(starting, true);
    return { group: target, sessionIds: moved };
  });
}

/** What a Session Groups channel answers with. */
type GroupAnswer = boolean | SessionGroup | SessionGroup[] | { group: SessionGroup | null; sessionIds: string[] };

async function safely(operation: () => Promise<GroupAnswer>): Promise<object> {
  try {
    return { success: true, data: await operation() };
  } catch (error) {
    if (error instanceof PaneError) return { success: false, error: paneErrorText(error), code: error.code, ...(error instanceof PaneCloudAskError && { ask: error.ask }) };
    return { success: false, error: error instanceof Error ? error.message : 'Session Groups operation failed' };
  }
}

function normalizeInput(input: SessionGroupInput): SessionGroupInput {
  return input.icon ? { ...input, icon: normalizeIcon(input.icon) } : input;
}

/** An image icon is cropped to a square and shrunk to 256 px here, so every computer gets the same small PNG; an SVG stays as it is. */
function nativeImageModule(): typeof import('electron').nativeImage | undefined {
  try {
    // oxlint-disable-next-line typescript/no-require-imports -- a static import of electron fails in plain Node, where it is the binary's path
    const electron: unknown = require('electron');
    if (decodeOptionalBoundary(electron, boundary.string) !== undefined) return undefined;
    // SAFETY: Electron's runtime module exposes nativeImage; plain Node's string was excluded above.
    return (electron as typeof import('electron')).nativeImage;
  } catch {
    return undefined;
  }
}

function normalizeIcon(icon: SessionGroupIconInput): SessionGroupIconInput {
  if (icon.kind !== 'image') return icon;
  if (icon.dataUrl.startsWith('data:image/svg+xml')) {
    // Stored larger than this, the group would not be read back after a restart.
    if (icon.dataUrl.length > SESSION_GROUP_IMAGE_MAX_BYTES * 1.4) throw new PaneError('ERR_GROUP_ICON_TOO_LARGE', 'That SVG is too large for a group icon. Nothing was changed.', 'Use an SVG under 400 KB, or a PNG or JPG of it.');
    return icon;
  }
  const nativeImage = nativeImageModule();
  // The daemon in plain Node has no image decoder: the desktop crops before it sends, and a picture from runpane must already be small.
  if (!nativeImage) {
    if (icon.dataUrl.length > SESSION_GROUP_IMAGE_MAX_BYTES * 1.4) throw new PaneError('ERR_GROUP_ICON_TOO_LARGE', 'That image is too large for a group icon, and this Pane cannot shrink it.', 'Choose it in Pane (open the group, click its icon, then Upload), which crops and shrinks it, or pass a PNG under 400 KB.');
    return icon;
  }
  const image = nativeImage.createFromDataURL(icon.dataUrl);
  if (image.isEmpty()) throw new PaneError('ERR_GROUP_ICON_UNREADABLE', 'Pane could not read that image.', 'Use a PNG, JPG or SVG file.');
  const { width, height } = image.getSize();
  const side = Math.min(width, height);
  const square = image.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side });
  const small = side > ICON_SIZE ? square.resize({ width: ICON_SIZE, height: ICON_SIZE, quality: 'best' }) : square;
  const dataUrl = small.toDataURL();
  if (dataUrl.length > SESSION_GROUP_IMAGE_MAX_BYTES * 1.4) throw new PaneError('ERR_GROUP_ICON_TOO_LARGE', 'That image is too large even at 256 px.', 'Use a simpler PNG, JPG or SVG.');
  return { kind: 'image', dataUrl };
}
