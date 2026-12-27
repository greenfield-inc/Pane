import { agentConfig } from '../../../shared/agents';
import { commandOf, type ToolPanel } from '../../../shared/types/panels';
import { CLAUDE_MANIFEST } from './agentStatus/manifests';
import type { panelManager } from './panelManager';

export const claudeDefaultTitle = agentConfig(CLAUDE_MANIFEST.id)?.title;
const TITLE_LIMIT = 80;

export function followsClaudeTitle(panel: ToolPanel): boolean {
  return panel.type === 'terminal' && !commandOf(panel) && (panel.metadata.autoTitle ?? panel.title === claudeDefaultTitle);
}

/** Claude prefixes OSC 0/2 titles with a star at rest and a spinner during a turn.
 * Ignore unmarked titles, including the shell's working directory after Claude exits. */
export async function syncClaudeTabTitle(panels: typeof panelManager, panelId: string, oscTitle: string): Promise<void> {
  if (!/^[✳◐-◓\u2800-\u28ff] /u.test(oscTitle)) return;
  const panel = panels.getPanel(panelId);
  if (!panel || !followsClaudeTitle(panel)) return;
  const name = oscTitle.slice(2).replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, ' ').trim();
  if (!name || name.toLowerCase() === claudeDefaultTitle?.toLowerCase()) return;
  const title = Array.from(name.slice(0, TITLE_LIMIT * 2)).slice(0, TITLE_LIMIT).join('').trimEnd();
  if (title !== panel.title) await panels.updatePanel(panelId, { title }, 'automatic');
}
