import { PaneError } from '../../../shared/paneError';
import { COMPUTER_SEPARATE_CODE } from '../../../shared/types/relay';
import type { AppConfig } from '../types/config';

/**
 * "Keep this computer separate": while it is on, this computer is the one that refuses. It links
 * with no other computer, hands out and saves no link token, and neither gives nor takes keys,
 * Pane secrets, 1Password references or secret leases. Phones and apps only skip it to stay quiet;
 * an old one that still asks is refused here. Pairing a phone with it is unchanged.
 */
export type SeparationConfig = Pick<AppConfig, 'keepSeparate'>;

/** Only an explicit `true` counts, so a hand-edited config never turns it on by accident, and a missing key is off. */
export function isKeptSeparate(config: SeparationConfig): boolean {
  return config.keepSeparate === true;
}

/** `outcome` says what did not happen, as a clause: "it was not linked with Build Box". */
export function separateRefusal(outcome: string): PaneError {
  return new PaneError(
    COMPUTER_SEPARATE_CODE,
    `This computer is kept separate from your other computers, so ${outcome}.`,
    'To allow it, turn off Keep this computer separate on that computer: Settings › Remote Access.',
  );
}

/** Throws while the switch is on. */
export function refuseWhileSeparate(config: SeparationConfig, outcome: string): void {
  if (isKeptSeparate(config)) throw separateRefusal(outcome);
}
