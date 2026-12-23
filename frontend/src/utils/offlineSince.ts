/** "9:14", in this computer's clock format. */
export function formatClock(iso: string | null): string {
  const date = new Date(iso ?? '');
  return Number.isNaN(date.getTime()) ? 'an unknown time' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * "3:10 PM" for an outage that began today, "Oct 30" for one from an earlier day: a clock time
 * alone would read as today's.
 */
export function formatOfflineSince(iso: string | null, now = new Date()): string {
  const date = new Date(iso ?? '');
  if (Number.isNaN(date.getTime())) return 'an unknown time';
  return date.toDateString() === now.toDateString() ? formatClock(iso) : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** "3:14 PM" for a time today, "Dec 9, 3:14 PM" for one on an earlier day. */
export function formatWhen(iso: string, now = new Date()): string {
  const date = new Date(iso);
  return date.toDateString() === now.toDateString() ? formatClock(iso) : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${formatClock(iso)}`;
}
