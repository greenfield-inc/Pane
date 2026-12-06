import { useMemo, useRef, useState } from 'react';
import { useOrchestrationSessionStore } from '../../../stores/orchestrationSessionStore';
import { useProfileCatalogStore } from '../../../stores/profileCatalogStore';
import { Modal } from '../../ui/Modal';
import { Button } from '../../ui/Button';
import type { UninstallTarget } from './browseProfiles';

/**
 * Uninstall a profile or a whole plugin (T-164 P-12, R15, R16): what leaves, here and on your other
 * computers; which running Sessions use it (they keep running from their own copy and only lose
 * Reload); when it is the plugin's last profile, that its files go too; and for a plugin you manage,
 * that your edits are kept for 30 days and come back if you install it again.
 */

export function UninstallProfileDialog({ target, onClose, onDone }: { target: UninstallTarget; onClose: () => void; onDone: (text: string) => void }) {
  const uninstall = useProfileCatalogStore(state => state.uninstall);
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const whole = !target.ref.includes('/');
  const { bundled } = target;
  const leaving = whole ? target.shown : target.shown.filter(entry => entry.ref === target.ref);
  const pluginGoes = !bundled && (whole || target.shown.length <= 1);
  const using = useMemo(() => sessions.filter(session => !session.archived && session.agentProfile && leaving.some(entry => entry.ref === session.agentProfile?.ref.split(':')[0])), [leaving, sessions]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await uninstall(target.ref);
      onDone(result.pluginRemoved
        ? `Uninstalled ${target.title}${result.keptFork ? '. Your edits are kept for 30 days: installing it again offers them back.' : '.'}`
        : `Uninstalled ${target.title}. You can install it again from Browse profiles.`);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setBusy(false);
    }
  };

  const names = leaving.map(entry => entry.title);
  return (
    <Modal isOpen onClose={onClose} size="sm" ariaLabel={`Uninstall ${target.title}`} initialFocusRef={cancelRef}>
      <div className="p-5" data-testid="profiles-uninstall-dialog">
        <h3 className="mb-3 text-lg font-medium text-text-primary">
          {whole ? `Uninstall ${target.title} and its ${leaving.length} ${leaving.length === 1 ? 'profile' : 'profiles'}?` : `Uninstall ${target.title}?`}
        </h3>
        <div className="space-y-2 text-[13px] text-text-secondary">
          {whole && target.mine && <p>You manage {target.plugin}: your changes are in its history.</p>}
          <p>{names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} leave` : `It leaves`} Profiles and New, here and on your other computers.{!pluginGoes && ' You can install it again from Browse profiles.'}</p>
          {using.length > 0 && (
            <p data-testid="profiles-uninstall-sessions">
              {using.length === 1 ? `1 running Session uses it: ${using[0].name}.` : `${using.length} running Sessions use it: ${using.map(session => session.name).join(', ')}.`}
              {' '}{using.length === 1 ? 'It keeps' : 'They keep'} running from {using.length === 1 ? 'its' : 'their'} own copy until archived or switched to another profile; {using.length === 1 ? 'it' : 'they'} just can't reload it.
            </p>
          )}
          {pluginGoes && !whole && <p>It was {target.plugin}'s only installed profile, so Pane removes the plugin's files too. Its source stays in Browse profiles.</p>}
          {pluginGoes && target.mine && <p>Your edits are kept in Pane's history of this plugin for 30 days: installing {target.plugin} again offers to bring them back.</p>}
          {bundled && leaving.length === target.shown.length && <p>{target.plugin} ships with Pane, so its files stay; its profiles are hidden until you install them again.</p>}
        </div>
        {error && <p role="alert" className="mt-3 text-[13px] text-status-error">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button ref={cancelRef} type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" variant="danger" onClick={() => { void run(); }} disabled={busy} data-testid="profiles-uninstall-confirm">{busy ? 'Uninstalling…' : 'Uninstall'}</Button>
        </div>
      </div>
    </Modal>
  );
}
