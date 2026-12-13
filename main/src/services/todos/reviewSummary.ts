import { bareIds } from '../notify/cardCheck';

/**
 * A review card is decided on its own (T-157), like any approval (T-144): its subtitle is the
 * summary, written as a plain-language headline of what was built, then "Try it:" with steps the
 * person can follow, then "Accept means:" with what happens next: which PRs merge, in what order,
 * and what blocks them, in words. Pane posts any summary; these are warnings, as notify gives.
 */
const TRY_IT = 'Try it:';
const ACCEPT_MEANS = 'Accept means:';

/** The example the warnings and the help text show. */
const REVIEW_SUMMARY_EXAMPLE = 'Switching to another Mac\'s Session is now instant.\\nTry it: on build 13, open All machines, arrow to the other Mac\'s chat and type there.\\nAccept means: the last three PRs merge, the keyboard fix first; nothing else blocks them.';

function hasLine(summary: string, label: string): boolean {
  return summary.split('\n').some(line => line.trim().toLowerCase().startsWith(label.toLowerCase()));
}

/** What a review summary misses for a person deciding from the card alone. */
export function checkReviewSummary(summary: string | undefined): string[] {
  const text = summary?.trim() ?? '';
  if (!text) return [`There is no --summary, so the review card says only the to-do's title. Write a headline of what was built, then "${TRY_IT}" and "${ACCEPT_MEANS}" lines, e.g. --summary "${REVIEW_SUMMARY_EXAMPLE}".`];
  const warnings: string[] = [];
  const headline = text.split('\n')[0]?.trim() ?? '';
  if (headline.toLowerCase().startsWith(TRY_IT.toLowerCase()) || headline.toLowerCase().startsWith(ACCEPT_MEANS.toLowerCase())) {
    warnings.push(`The summary starts with "${headline.split(':')[0]}:": put a one-line headline of what was built, in plain words, first.`);
  }
  if (!hasLine(text, TRY_IT)) warnings.push(`The summary has no "${TRY_IT}" line: give steps the person can follow to see it working.`);
  if (!hasLine(text, ACCEPT_MEANS)) warnings.push(`The summary has no "${ACCEPT_MEANS}" line: say what happens after Accept, which PRs merge and in what order, and what blocks them, in words.`);
  const ids = bareIds(text);
  if (ids.length) warnings.push(`The summary names ${ids.join(', ')} only by id: say what each is beside it ("T-87 (the base switching PR, which the others build on)") or name it instead, for a reader who never saw the Session.`);
  return warnings;
}
