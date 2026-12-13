import { useWindowOverlay } from './ControlStrip';
import { StripMenuLayer, type StripMenuItem } from './StripMenuLayer';

export type { StripMenuItem };

/**
 * The menu of the strip's "…" button on the iPhone Duo, drawn like the system's pull-down menu: a
 * rounded card that rises from the button over the sidebar, one compact row per action with its
 * symbol first. A row runs at once and closes the menu; a tap anywhere else closes it. Render it as
 * a direct child of the screen's root view, like the strip.
 */
export function StripMenu({ visible, onClose, items, testID }: {
  visible: boolean;
  onClose: () => void;
  items: readonly StripMenuItem[];
  testID?: string;
}) {
  const layer = visible ? <StripMenuLayer onClose={onClose} items={items} testID={testID} /> : null;
  // Unfolded, the screen ends at the sidebar: the window draws the menu, over the sidebar too.
  const drawnByWindow = useWindowOverlay(layer);
  return drawnByWindow ? null : layer;
}
