import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { cn } from '../../utils/cn';

/** A group's icon: a letter on its colour, an emoji on a tint of it, or its picture. */
export function GroupIcon({ group, size, className }: { group: Pick<SessionGroup, 'icon' | 'color' | 'name'>; size: number; className?: string }) {
  const { icon, color } = group;
  const radius = Math.round(size * 0.24);
  if (icon.kind === 'image') {
    return <img src={icon.dataUrl} alt="" draggable={false} className={cn('shrink-0 object-cover', className)} style={{ width: size, height: size, borderRadius: radius }} />;
  }
  return (
    <span
      aria-hidden="true"
      className={cn('inline-flex shrink-0 select-none items-center justify-center font-semibold leading-none', className)}
      // The group's own colour is data the person chose, not a theme colour: a light tint behind, the colour itself for the letter.
      style={{ width: size, height: size, borderRadius: radius, backgroundColor: `${color}26`, color, fontSize: icon.kind === 'emoji' ? size * 0.5 : size * 0.42 }}
    >
      {icon.kind === 'letter' ? icon.letter : icon.emoji}
    </span>
  );
}
