import type { SessionUsageLimit } from '../../../../shared/types/orchestrationSession';
import { isKnownZone, zonedInstant, zonedParts } from '../todos/snoozeClock';

// Match a whole agent notice. A terminal must also show the agent's error marker.
const notices = [
  /^(?:you['’]ve hit your (?:session |weekly |usage )?limit|(?:claude (?:code )?)?usage limit reached|rate limit (?:reached|exceeded))(?:[., ·]*resets? (?:at |on |in )?(.+?))?[.!]?$/i,
  /^you['’]ve hit your usage limit\.(?: (?:upgrade |visit |to get more |you can )[^\n]*? )?(?:or )?try again (?:at |on |in )?(.+?)\.?$/i,
  /^(?:you['’]ve hit your usage limit|rate limit (?:reached|exceeded))\. (?:please )?try again (?:at |on |in )?(.+?)\.?$/i,
];

function resetTime(value: string, now: number): number | undefined {
  const duration = /^(\d{1,4})\s*(min(?:ute)?s?|h(?:our)?s?|s(?:ec(?:ond)?)?s?)$/i.exec(value);
  if (duration && Number(duration[1]) > 0) {
    const unit = duration[2].toLowerCase()[0];
    return now + Number(duration[1]) * (unit === 'h' ? 3600000 : unit === 'm' ? 60000 : 1000);
  }
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)) {
    const at = Date.parse(value);
    return at > now ? at : undefined;
  }
  const clock = /^(?:(?:(\w{3,9}) (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?|tomorrow),? (?:at )?)?(\d{1,2})(?::(\d\d))?\s*(am|pm)?(?: \(?([a-z_+/-]+)\)?)?$/i.exec(value);
  if (!clock) return undefined;
  const [, month, day, year, hour, minute, ampm, zone] = clock;
  if (zone && !isKnownZone(zone)) return undefined;
  if (ampm ? +hour < 1 || +hour > 12 : !minute || +hour > 23) return undefined;
  if (Number(minute ?? 0) > 59) return undefined;
  const today = zonedParts(now, zone);
  const wall = {
    year: Number(year ?? today.year),
    month: month ? 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(month.slice(0, 3).toLowerCase()) + 1 : today.month,
    day: Number(day ?? today.day) + Number(/^tomorrow/i.test(value)),
    hour: ampm ? +hour % 12 + (/pm/i.test(ampm) ? 12 : 0) : +hour,
    minute: Number(minute ?? 0),
  };
  if (!wall.month || !wall.day || (day && +day > new Date(Date.UTC(wall.year, wall.month, 0)).getUTCDate())) return undefined;
  let at = zonedInstant(wall, zone);
  if (at <= now && !year) {
    if (month) wall.year++;
    else wall.day++;
    at = zonedInstant(wall, zone);
  }
  return at > now ? at : undefined;
}

const terminalMarkers = { claude: '⎿', codex: '■' } satisfies Partial<Record<SessionUsageLimit['agent'], string>>;

interface LimitEvidence {
  agent?: SessionUsageLimit['agent'];
  turnText?: string;
  turnError?: string;
  quota?: { resetsAt?: string };
  screen?: string;
  blocked?: boolean;
}

function notice(text: string | undefined, now: number) {
  if (!text || text.length > 1000) return undefined;
  const message = text.trim().replace(/^The agent reported an error: /i, '').replace(/^(?:API Error: |Error: )?(?:429[: ]+)?/i, '').replace(/\s+/g, ' ');
  for (const pattern of notices) {
    const match = pattern.exec(message);
    if (!match) continue;
    const resetAt = match[1] ? resetTime(match[1], now) : undefined;
    // Never treat arbitrary prose following "resets" as part of a notice.
    if (match[1] && !resetAt && !/^\d{1,2}(?::\d\d)?(?:am|pm)?(?: \([a-z_/-]+\))?$/i.test(match[1])) continue;
    return { resetAt };
  }
  return undefined;
}

export function sessionLimit(output: LimitEvidence, now: number): Pick<SessionUsageLimit, 'resetAt' | 'advisory'> | undefined {
  if (output.quota) {
    const reset = output.quota.resetsAt;
    return { resetAt: (reset && resetTime(reset, now)) || notice(output.turnError, now)?.resetAt || notice(output.turnText, now)?.resetAt };
  }
  if (output.screen === undefined) {
    const error = notice(output.turnError, now);
    if (error) return error;
    const reply = notice(output.turnText, now);
    return reply && { ...reply, advisory: true };
  }

  const tail = output.screen.trimEnd().split('\n').slice(-18);
  let index = tail.length - 1;
  while (index >= 0 && !/^\s*[⎿■]\s+/.test(tail[index])) index--;
  if (index < 0) return undefined;
  const lines = tail.slice(index);
  if (!Object.entries(terminalMarkers).some(([agent, marker]) => output.agent === agent && lines[0].trimStart().startsWith(marker))) return undefined;
  const menu = lines.some(line => /❯\s*\/rate-limit-options/.test(line))
    && lines.some(line => /1\. Stop and wait for limit to reset/i.test(line));
  if (output.blocked && !menu) return undefined;
  // Claude prefixes both notices and tool output with this glyph.
  const claude = /^\s*⎿/.test(lines[0]);
  if (claude && !/^\s*⎿\s+you['’]ve hit your /i.test(lines[0])) return undefined;
  if (lines.slice(1).some(line => /^\s*[⏺●•]/.test(line))) return undefined;
  const footer = lines.findIndex(line => /^\s*(?:[─━]{4,}|[❯›]|\/extra-usage)/.test(line));
  const text = lines.slice(0, footer < 0 ? undefined : footer).join(' ').replace(/^\s*[⎿■]\s+/, '');
  const hit = notice(text, now);
  if (!hit || (!menu && /^\s*[⏺●]\s*\w+\(/.test(tail[index - 1] ?? ''))) return undefined;
  // A marker alone can be pasted or printed by a tool. Only a live limit menu confirms it.
  return claude && menu && output.blocked ? hit : { ...hit, advisory: true };
}
