import type { NamedComputer } from '../../stores/computerAccountsStore';
import { isMac } from '../../utils/platformUtils';
import { THIS_COMPUTER } from '../../utils/machineList';

/** "this Mac" after the name of the computer the person sits at; nothing for another, or while it has no other name. */
export function ThisComputerNote({ computer }: { computer: NamedComputer }) {
  if (!computer.here || computer.name === THIS_COMPUTER) return null;
  return <span className="flex-none text-xs font-normal text-text-tertiary">{isMac() ? 'this Mac' : 'this computer'}</span>;
}
