import { questionsOf } from '@shared/approvalReply';
import { approvalHolder } from '@shared/approvalStatus';
import type { NotifyItem } from '@shared/types/notify';

/**
 * What a tap on an approval would answer. Its words are in it too: an orchestrator that relays a
 * worker's question rewords it without a new version.
 */
export function approvalMark(item: NotifyItem): string {
  return JSON.stringify([
    item.id, item.version ?? 1, item.state, approvalHolder(item), item.reply?.state, item.readyAgain !== undefined, item.title, item.context, item.detail,
    questionsOf(item).map(({ title, why, choices }) => [title, why, choices.map(({ label, detail }) => [label, detail])]),
  ]);
}
