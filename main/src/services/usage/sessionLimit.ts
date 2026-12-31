import type { SessionUsageLimit } from '../../../../shared/types/orchestrationSession';
import { agentAccountVendor } from '../../../../shared/types/agentAccounts';
import { showsLimitMenu, USAGE_LIMIT_WORDS, usageLimitNotice } from '../agents/agentScreenSignature';
import { isKnownZone, zonedInstant, zonedParts } from '../todos/snoozeClock';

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

interface LimitEvidence {
  agent?: SessionUsageLimit['agent'];
  turnText?: string;
  turnError?: string;
  quota?: { resetsAt?: string };
  screen?: string;
  blocked?: boolean;
}

/** A chat's last reply, or the error its last turn failed with, when it is the vendor's notice and nothing more. */
export function usageLimitReply(text: string | undefined): string | undefined {
  const line = text?.trim().replace(/^The agent reported an error: /u, '').replace(/^(?:API Error: |Error: )?(?:429[: ]+)?/u, '');
  return line && line.length < 300 && !line.includes('\n') && USAGE_LIMIT_WORDS.test(line) ? line : undefined;
}

const RESET_WORDS = /\b(?:resets?|try again) (?:at |on |in )?(.+?)[.!]*$/iu;
const resetOf = (notice: string | undefined, now: number) => {
  const words = notice && RESET_WORDS.exec(notice)?.[1];
  return words ? resetTime(words, now) : undefined;
};

function replyLimit(text: string | undefined, now: number) {
  const reply = usageLimitReply(text);
  if (!reply) return undefined;
  const words = RESET_WORDS.exec(reply)?.[1];
  const resetAt = resetOf(reply, now);
  // Never treat arbitrary prose following "resets" as part of a notice.
  if (words && !resetAt && !/^\d{1,2}(?::\d\d)?(?:am|pm)?(?: \([a-z_/-]+\))?$/i.test(words)) return undefined;
  return { resetAt };
}

/** `usageLimitNotice` finds the notice on a terminal's screen, as it does for a worker's state; this adds when the limit resets. */
export function sessionLimit(output: LimitEvidence, now: number): Pick<SessionUsageLimit, 'resetAt' | 'advisory'> | undefined {
  if (output.quota) {
    const reset = output.quota.resetsAt;
    return { resetAt: (reset && resetTime(reset, now)) || replyLimit(output.turnError, now)?.resetAt || replyLimit(output.turnText, now)?.resetAt };
  }
  if (output.screen === undefined) {
    const error = replyLimit(output.turnError, now);
    if (error) return error;
    const reply = replyLimit(output.turnText, now);
    return reply && { ...reply, advisory: true };
  }
  const notice = usageLimitNotice(output.screen, agentAccountVendor(output.agent));
  if (!notice) return undefined;
  const resetAt = resetOf(notice, now);
  // A notice alone can be pasted or printed by a tool. Only a live limit menu confirms it.
  return output.blocked && showsLimitMenu(output.screen) ? { resetAt } : { resetAt, advisory: true };
}
