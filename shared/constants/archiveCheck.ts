/**
 * `sessions:delete` answers with this code when archiving would delete work git can't bring back, or
 * Pane can't tell. Nothing was archived; the same call with `{ checked: true }` archives anyway, once
 * the person has read why.
 */
export const ARCHIVE_WOULD_LOSE_WORK = 'ERR_ARCHIVE_WOULD_LOSE_WORK';
