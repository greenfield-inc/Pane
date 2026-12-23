import { withSideOfText } from './profilesText';

/**
 * Auto-continue text in the instructions and skills Pane writes. `<!-- pane:auto-continue -->` …
 * `<!-- /pane:auto-continue -->` marks what holds only while the switch is on, and
 * `<!-- pane:no-auto-continue -->` … `<!-- /pane:no-auto-continue -->` the text it replaces, so with
 * the switch off an agent reads nothing about it.
 */
export function withAutoContinueText(text: string, on: boolean): string {
  return withSideOfText(text, { on: 'pane:auto-continue', off: 'pane:no-auto-continue' }, on);
}
