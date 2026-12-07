/**
 * A dialog whose caller unmounts it while open (`{show && <Dialog isOpen />}`)
 * has no closing state for Radix to animate. Just before it goes, this leaves
 * an inert copy of its scrim and panel in place, marked closed so the glass
 * fade-out runs on it (index.css, "Floating glass motion"), and removes the
 * copy when that ends. Where nothing animates, the copy goes at once.
 */
export function leaveClosingCopies(nodes: ReadonlyArray<HTMLElement | null>): void {
  for (const node of nodes) {
    if (!node?.parentNode) continue;
    // SAFETY: cloneNode of an HTMLElement returns an HTMLElement.
    const copy = node.cloneNode(true) as HTMLElement;
    copy.removeAttribute('id');
    // No longer a dialog to anything that asks (shortcuts, focus, assistive tech).
    copy.removeAttribute('aria-modal');
    copy.removeAttribute('role');
    copy.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
    copy.dataset.state = 'closed';
    copy.setAttribute('aria-hidden', 'true');
    copy.inert = true;
    node.after(copy);

    const name = getComputedStyle(copy).animationName;
    if (!name || name === 'none') {
      copy.remove();
      continue;
    }
    const remove = (event: AnimationEvent) => {
      if (event.target === copy) copy.remove();
    };
    copy.addEventListener('animationend', remove);
    copy.addEventListener('animationcancel', remove);
    // Never left behind, whatever happens to the animation.
    window.setTimeout(() => copy.remove(), 1000);
  }
}
