import fs from 'node:fs';
import path from 'node:path';
import { boundary, decodeBoundary, type BoundarySchema, type InferSchema, type JsonObject, type JsonValue } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { invokeDaemon } from './daemonClient';
import { getPaneOrchestrationSessionId, getPanePanelId, getPaneSessionId } from './env';
import { RunpaneError } from './errors';
import { cliTimeZone } from './todoTimes';

// The CLI's copy of shared/types/sessionGroups.ts and the Session timer result, which this package cannot import.
// runpane-py's session_groups.py does the same, line for line.

const iconSchema = boundary.union(
  boundary.object({ kind: boundary.literal('letter'), letter: boundary.string }),
  boundary.object({ kind: boundary.literal('emoji'), emoji: boundary.string }),
  boundary.object({ kind: boundary.literal('image'), dataUrl: boundary.string }),
);
type GroupIcon = InferSchema<typeof iconSchema>;
/** A picked icon: `icon` then holds the letter it stands for, which older Panes show. */
const glyphSchema = boundary.object({ name: boundary.nullable(boundary.string), letter: boundary.string, at: boundary.number });

const groupSchema = boundary.object({
  id: boundary.string,
  name: boundary.string,
  description: boundary.optional(boundary.string),
  icon: iconSchema,
  glyph: boundary.optional(glyphSchema),
  color: boundary.string,
  instructions: boundary.optional(boundary.string),
  position: boundary.number,
});
type SessionGroup = InferSchema<typeof groupSchema>;
const groupsSchema = boundary.array(groupSchema);
const deleteSchema = boundary.object({ group: groupSchema, sessionIds: boundary.array(boundary.string) });
const groupChangeSchema = boundary.object({ group: boundary.nullable(groupSchema), sessionIds: boundary.array(boundary.string) });

const sessionListSchema = boundary.object({
  sessions: boundary.array(boundary.object({ id: boundary.string, name: boundary.string, groupId: boundary.optional(boundary.string), archived: boundary.optional(boundary.boolean) })),
});
type SessionRow = InferSchema<typeof sessionListSchema>['sessions'][number];

const IMAGE_TYPES = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.svg', 'image/svg+xml']]);

const timerResultSchema = boundary.object({
  ok: boundary.literal(true),
  sessionId: boundary.string,
  sessionName: boundary.string,
  at: boundary.optional(boundary.string),
  reading: boundary.optional(boundary.string),
  triggerId: boundary.optional(boundary.string),
  message: boundary.string,
  nextCommand: boundary.string,
});

interface SessionTimerRequest {
  sessionId?: string;
  callerPanelId?: string;
  callerPaneId?: string;
  when?: string;
  zone?: string;
  message?: string;
  name?: string;
  cron?: string;
  github?: string;
  compact?: boolean;
  compactMessage?: string;
  trigger?: string;
  why?: string;
  limit?: number;
  until?: string;
}

const doctorSchema = boundary.object({
  app: boundary.object({ version: boundary.string }),
  daemon: boundary.object({ features: boundary.optional(boundary.array(boundary.string)) }),
});

/** A Pane from before triggers could stop drops the limit and would run the trigger forever, so it is refused first. */
async function assertHostStopsTriggers(parsed: ParsedArgs): Promise<void> {
  const doctor = await invokeDaemon('runpane:doctor', [], doctorSchema, { paneDir: parsed.paneDir });
  if (doctor.daemon.features?.includes('trigger-stops')) return;
  throw new RunpaneError('ERR_RUNPANE_TRIGGER_STOPS_UNSUPPORTED', `Pane ${doctor.app.version} is too old for triggers that stop by themselves. Nothing was changed.`, 'Update Pane with `runpane update` and restart it, then run this again.');
}

/** `runpane sessions snooze|wake|send-later|add-trigger|remove-trigger|stop-trigger`: the host reads --until and --at in this machine's zone and says the exact time. send-later is add-trigger --at. */
export async function runSessionTimer(parsed: ParsedArgs): Promise<number> {
  const verb = parsed.command.split(' ')[1];
  const sessionId = parsed.sessionId?.trim() || getPaneOrchestrationSessionId();
  const caller = { callerPanelId: getPanePanelId(), callerPaneId: getPaneSessionId() };
  const request: SessionTimerRequest = { sessionId, ...caller };
  if (verb === 'snooze') {
    if (!parsed.snoozeUntil?.trim()) throw new RunpaneError('ERR_RUNPANE_TIME_REQUIRED', 'runpane sessions snooze needs --until. Nothing was changed.', 'Pass --until "tomorrow", "in 4 hours" or "fri 2pm".');
    request.when = parsed.snoozeUntil;
    request.zone = cliTimeZone();
    request.message = parsed.message;
  } else if (verb === 'send-later' || verb === 'add-trigger') {
    // send-later is add-trigger --at.
    const at = parsed.groupFlags?.at?.trim();
    const cron = verb === 'add-trigger' ? parsed.cron?.trim() : undefined;
    const github = parsed.groupFlags?.github?.trim();
    const usage = verb === 'send-later' ? 'Pass --at "fri 2pm" and --message "<text>".' : 'Pass --at "fri 2pm" (once), --name <name> --cron "0 9 * * 1-5" (repeats) or --name <name> --github <owner/name> (when CI fails), and --message "<text>".';
    if (!at && !cron && !github) throw new RunpaneError('ERR_RUNPANE_TIME_REQUIRED', `runpane sessions ${verb} needs ${verb === 'send-later' ? '--at' : '--at, --cron or --github'}. Nothing was scheduled.`, usage);
    if (at && cron) throw new RunpaneError('ERR_RUNPANE_TRIGGER_FIELDS', 'runpane sessions add-trigger takes --at or --cron, not both. Nothing was scheduled.', usage);
    if (github && (at || cron)) throw new RunpaneError('ERR_RUNPANE_TRIGGER_FIELDS', 'runpane sessions add-trigger takes --github without --at or --cron. Nothing was scheduled.', 'Pass --name <name> --github <owner/name> --message "<text>".');
    if ((cron || github) && !parsed.name?.trim()) throw new RunpaneError('ERR_RUNPANE_TRIGGER_FIELDS', `runpane sessions add-trigger ${cron ? '--cron' : '--github'} needs --name. Nothing was added.`, usage);
    if (!parsed.message?.trim()) throw new RunpaneError('ERR_RUNPANE_MESSAGE_REQUIRED', `runpane sessions ${verb} needs --message. Nothing was scheduled.`, usage);
    if (at) {
      request.when = at;
      request.zone = cliTimeZone();
    }
    request.cron = cron;
    request.github = github;
    request.name = parsed.name;
    request.message = parsed.message;
    request.why = parsed.groupFlags?.why;
    request.compact = parsed.groupFlags?.compact;
    request.compactMessage = parsed.groupFlags?.compactMessage;
    const times = parsed.groupFlags?.times?.trim();
    if (times !== undefined && !/^\d+$/.test(times)) throw new RunpaneError('ERR_RUNPANE_TRIGGER_FIELDS', 'runpane sessions add-trigger --times takes a whole number of runs. Nothing was scheduled.', 'Pass a number such as --times 4.');
    request.limit = times === undefined ? undefined : Number(times);
    request.until = parsed.snoozeUntil;
    if (at && (request.limit !== undefined || request.until !== undefined)) throw new RunpaneError('ERR_RUNPANE_TRIGGER_FIELDS', 'runpane sessions add-trigger takes --times and --until only with --cron or --github: --at runs once. Nothing was scheduled.', usage);
    if (request.limit !== undefined || request.until !== undefined) await assertHostStopsTriggers(parsed);
  } else if (verb === 'remove-trigger' || verb === 'stop-trigger') {
    if (!parsed.groupFlags?.trigger?.trim()) throw new RunpaneError('ERR_RUNPANE_TRIGGER_FIELDS', `runpane sessions ${verb} needs --trigger. Nothing was ${verb === 'stop-trigger' ? 'stopped' : 'deleted'}.`, 'Run `runpane sessions get` for its triggers, then pass --trigger <id|name>.');
    request.trigger = parsed.groupFlags.trigger;
    request.why = parsed.groupFlags.why;
    if (verb === 'stop-trigger') await assertHostStopsTriggers(parsed);
  }
  const result = await invokeDaemon(`runpane:sessions:${verb}`, [request], timerResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(result.message);
    console.log(`Next: ${result.nextCommand}`);
  }
  return 0;
}

const responseSchema = boundary.object({ success: boundary.boolean, data: boundary.optional(boundary.json), error: boundary.optional(boundary.string), code: boundary.optional(boundary.string) });

/** Calls a `{ success, data }` channel and decodes its data. */
async function call<T>(parsed: ParsedArgs, channel: string, args: JsonValue[], schema: BoundarySchema<T>): Promise<T> {
  const response = await invokeDaemon(channel, args, responseSchema, { paneDir: parsed.paneDir });
  if (!response.success) {
    const [message, next] = (response.error ?? 'Pane could not change the groups.').split('\nNext: ');
    throw new RunpaneError(response.code ?? 'ERR_RUNPANE_GROUPS', message, next);
  }
  return decodeBoundary(response.data, schema);
}

async function sessions(parsed: ParsedArgs): Promise<SessionRow[]> {
  const data = await call(parsed, 'orchestration-sessions:list', [{ summary: true }], sessionListSchema);
  return data.sessions.filter(session => session.archived !== true);
}

function words(parsed: ParsedArgs, min: number, usage: string): string[] {
  const list = parsed.groupArgs ?? [];
  if (list.length < min) throw new RunpaneError('ERR_RUNPANE_GROUP_REQUIRED', `runpane ${parsed.command} needs ${usage}. Nothing was changed.`, `Run \`runpane ${parsed.command} --help\`.`);
  return list;
}

/** --icon: an image file when the path exists, else an emoji, one or two letters, or an icon's name, which Pane checks. */
function readIcon(value: string | undefined): GroupIcon | { kind: 'glyph'; glyph: string } | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  const type = IMAGE_TYPES.get(path.extname(text).toLowerCase());
  if (type && fs.existsSync(text)) return { kind: 'image', dataUrl: `data:${type};base64,${fs.readFileSync(text).toString('base64')}` };
  if (type) throw new RunpaneError('ERR_RUNPANE_ICON_MISSING', `--icon ${text} looks like an image file, but there is none there. Nothing was changed.`, 'Pass the path of a PNG, JPG or SVG, an emoji, a letter, or an icon name such as rocket.');
  if (/^\p{L}{1,2}$/u.test(text)) return { kind: 'letter', letter: text.toLocaleUpperCase() };
  if (/\p{Extended_Pictographic}/u.test(text)) return { kind: 'emoji', emoji: text };
  if (/^[a-z][a-z0-9-]{2,}$/.test(text)) return { kind: 'glyph', glyph: text };
  throw new RunpaneError('ERR_RUNPANE_ICON', `--icon "${text}" is not a letter, an emoji, an icon name or an image file. Nothing was changed.`, 'Pass one or two letters, an emoji, an icon name such as rocket, or the path of a PNG, JPG or SVG.');
}

function readInstructions(file: string | undefined): string | undefined {
  if (file === undefined) return undefined;
  return fs.readFileSync(file === '-' ? 0 : file, 'utf8');
}

function groupInput(parsed: ParsedArgs): JsonObject {
  const flags = parsed.groupFlags ?? {};
  const input: JsonObject = {};
  if (parsed.name !== undefined) input.name = parsed.name;
  if (flags.description !== undefined) input.description = flags.description;
  if (flags.color !== undefined) input.color = flags.color;
  const icon = readIcon(flags.icon);
  if (icon) input.icon = { ...icon };
  const instructions = readInstructions(flags.instructionsFile);
  if (instructions !== undefined) input.instructions = instructions;
  return input;
}

function iconText({ icon, glyph }: SessionGroup): string {
  if (glyph?.name && icon.kind === 'letter' && icon.letter === glyph.letter) return glyph.name;
  return icon.kind === 'letter' ? icon.letter : icon.kind === 'emoji' ? icon.emoji : 'image';
}

interface GroupOutput {
  group?: SessionGroup | null;
  groups?: Array<SessionGroup & { sessionCount?: number }>;
  sessions?: Array<{ id: string; name: string }>;
  message?: string;
}

function printGroup(group: SessionGroup, members: SessionRow[] | undefined, instructions: boolean): void {
  console.log(`${group.name}  (${group.id})`);
  if (group.description) console.log(group.description);
  console.log(`Icon: ${iconText(group)} in ${group.color}`);
  if (members) console.log(`Sessions (${members.length}): ${members.map(session => session.name).join(', ') || 'none'}`);
  if (instructions) console.log(`\nInstructions:\n${group.instructions ?? '(none)'}`);
  else if (group.instructions) console.log('Instructions: yes (show them with --instructions)');
}

function output(parsed: ParsedArgs, json: GroupOutput, text: () => void): number {
  if (parsed.json) console.log(JSON.stringify({ ok: true, ...json }, null, 2));
  else text();
  return 0;
}

/** `runpane groups <verb>`. */
export async function runGroups(parsed: ParsedArgs): Promise<number> {
  const verb = parsed.command.split(' ')[1];
  switch (verb) {
    case 'list': {
      const [groups, rows] = await Promise.all([call(parsed, 'session-groups:list', [], groupsSchema), sessions(parsed)]);
      const listed = groups.map(group => ({ ...group, sessionCount: rows.filter(row => row.groupId === group.id).length }));
      return output(parsed, { groups: listed }, () => {
        if (listed.length === 0) console.log('No Session Groups yet. Make one with `runpane groups create --name <name>`.');
        for (const group of listed) console.log(`${group.name}  ${group.sessionCount} Session${group.sessionCount === 1 ? '' : 's'}${group.description ? `  ${group.description}` : ''}`);
      });
    }
    case 'show': {
      const [name] = words(parsed, 1, '<group>');
      const groups = await call(parsed, 'session-groups:list', [], groupsSchema);
      const group = groups.find(item => item.id === name) ?? groups.find(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      if (!group) throw new RunpaneError('ERR_GROUP_NOT_FOUND', `No Session Group is named or has the id "${name}". Nothing was changed.`, 'Pick one from `runpane groups list`.');
      const members = (await sessions(parsed)).filter(row => row.groupId === group.id);
      return output(parsed, { group, sessions: members.map(({ id, name: sessionName }) => ({ id, name: sessionName })) }, () => printGroup(group, members, parsed.groupFlags?.instructions === true));
    }
    case 'create': {
      const group = await call(parsed, 'session-groups:create', [groupInput(parsed)], groupSchema);
      return output(parsed, { group, message: `Made Session Group ${group.name}.` }, () => console.log(`Made Session Group ${group.name} (${group.id}).`));
    }
    case 'edit': {
      const [name] = words(parsed, 1, '<group>');
      const group = await call(parsed, 'session-groups:update', [{ group: name }, groupInput(parsed)], groupSchema);
      return output(parsed, { group, message: `Changed Session Group ${group.name}.` }, () => console.log(`Changed Session Group ${group.name}.`));
    }
    case 'delete': {
      const [name] = words(parsed, 1, '<group>');
      const result = await call(parsed, 'session-groups:delete', [{ group: name }], deleteSchema);
      const message = `Deleted Session Group ${result.group.name}; ${result.sessionIds.length} Session${result.sessionIds.length === 1 ? '' : 's'} left it and stay, in no group.`;
      return output(parsed, { group: result.group, message }, () => console.log(message));
    }
    case 'move': {
      const [name] = words(parsed, 1, '<group>');
      const { before, position } = parsed.groupFlags ?? {};
      if ((before === undefined) === (position === undefined)) throw new RunpaneError('ERR_RUNPANE_GROUP_MOVE', 'runpane groups move needs --before <group> or --position <n>, not both. Nothing was changed.', 'Pass one of them, such as --position 1.');
      const groups = await call(parsed, 'session-groups:list', [], groupsSchema);
      const find = (selector: string) => groups.find(item => item.id === selector) ?? groups.find(item => item.name.toLocaleLowerCase() === selector.toLocaleLowerCase());
      const moving = find(name);
      if (!moving) throw new RunpaneError('ERR_GROUP_NOT_FOUND', `No Session Group is named or has the id "${name}". Nothing was changed.`, 'Pick one from `runpane groups list`.');
      const rest = groups.filter(item => item.id !== moving.id);
      let index: number;
      if (before !== undefined) {
        const target = find(before);
        if (!target || target.id === moving.id) throw new RunpaneError('ERR_GROUP_NOT_FOUND', `--before "${before}" names no other Session Group. Nothing was changed.`, 'Pick one from `runpane groups list`.');
        index = rest.findIndex(item => item.id === target.id);
      } else {
        const place = Number(position);
        if (!Number.isInteger(place) || place < 1) throw new RunpaneError('ERR_RUNPANE_GROUP_MOVE', `--position ${position} is not a place; 1 is first. Nothing was changed.`, 'Pass a whole number from 1.');
        index = Math.min(place - 1, rest.length);
      }
      rest.splice(index, 0, moving);
      const ordered = await call(parsed, 'session-groups:reorder', [{ ids: rest.map(item => item.id) }], groupsSchema);
      return output(parsed, { groups: ordered }, () => console.log(`Tiles: ${ordered.map(item => item.name).join(', ')}.`));
    }
    case 'add':
    case 'remove': {
      const list = words(parsed, verb === 'add' ? 2 : 1, verb === 'add' ? '<group> <session>...' : '<session>...');
      const [group, ...sessionIds] = verb === 'add' ? list : [null, ...list];
      const result = await call(parsed, 'session-groups:assign', [{ group, sessionIds }], groupChangeSchema);
      const message = result.group
        ? `Moved ${result.sessionIds.length} Session${result.sessionIds.length === 1 ? '' : 's'} into ${result.group.name}.`
        : `Took ${result.sessionIds.length} Session${result.sessionIds.length === 1 ? '' : 's'} out of their group.`;
      return output(parsed, { ...(result.group && { group: result.group }), message }, () => console.log(message));
    }
    default:
      throw new RunpaneError('ERR_RUNPANE_UNKNOWN_COMMAND', `runpane ${parsed.command} is not a groups command.`, 'Run `runpane groups --help`.');
  }
}
