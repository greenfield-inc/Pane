import { isTabLink, type NotifyItem, type NotifyLink } from '../../../../shared/types/notify';

/** The file or page a link names; undefined for a tab or another approval. */
export function linkTarget(link: NotifyLink): string | undefined {
  if (isTabLink(link) || 'approval' in link) return undefined;
  return 'path' in link ? link.path : link.url;
}

/**
 * A card's next links, each with who added it: one the card (or an earlier version) already had keeps its own
 * record, and a new one is `by`'s, from now. Without `by` the asker added it, which the card itself says.
 */
export function withOrigins(item: Pick<NotifyItem, 'links' | 'versions'>, next: readonly NotifyLink[], by?: string): NotifyLink[] {
  const had = [...item.links ?? [], ...(item.versions ?? []).flatMap(version => version.links ?? [])];
  return next.map(link => {
    const target = linkTarget(link);
    if (target === undefined) return link;
    const known = had.find(other => linkTarget(other) === target);
    if (known) return { ...known, label: link.label };
    return by === undefined ? link : { ...link, addedBy: adderName(by), addedAt: Date.now() };
  });
}

/** A card names its relaying orchestrator "the Ship orchestrator"; a list of files says "Ship orchestrator". */
function adderName(name: string): string {
  return name.replace(/^the (?=.+ orchestrator$)/u, '');
}

/** A card's links, earlier versions' too, each with when it was added: for a card that replaces this one and starts at its own time. */
export function datedLinks(item: NotifyItem): NotifyLink[] {
  return [...item.links ?? [], ...(item.versions ?? []).flatMap(version => version.links ?? [])]
    .map(link => (isTabLink(link) || 'approval' in link ? link : { ...link, addedAt: linkAdded(item, link).at }));
}

/** Who added a card's link, and when. An updated card keeps its earlier links: the asker added each with the first version that has it. */
export function linkAdded(item: NotifyItem, link: NotifyLink) {
  const { session, name } = item.source;
  const target = linkTarget(link);
  const versions = [...item.versions ?? [], { links: item.links, at: item.revision?.at ?? item.createdAt }];
  return {
    by: ('addedBy' in link ? link.addedBy : undefined) ?? (session?.orchestrator ? `${session.name} orchestrator` : name),
    at: ('addedAt' in link ? link.addedAt : undefined) ?? versions.find(version => version.links?.some(other => linkTarget(other) === target))?.at ?? item.createdAt,
  };
}
