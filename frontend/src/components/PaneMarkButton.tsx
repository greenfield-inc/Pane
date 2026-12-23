import paneMark from '../assets/pane-mark.svg';
import { playLaunchIntro } from '../launchIntro/launchIntro';
import { cn } from '../utils/cn';

/**
 * The Pane mark at the top left of the window (the sidebar's header, or the top of its collapsed
 * rail). Clicking it replays the launch animation over the window; it ends where the person was.
 */
export function PaneMarkButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      aria-label="Pane"
      data-testid="pane-mark"
      onClick={() => { playLaunchIntro('replay'); }}
      className={cn(
        'flex shrink-0 items-center justify-center rounded transition-transform duration-normal ease-out-strong hover:scale-110 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive motion-reduce:transition-none motion-reduce:hover:scale-100',
        className,
      )}
    >
      <img src={paneMark} alt="" draggable={false} className="h-[18px] w-[18px]" />
    </button>
  );
}
