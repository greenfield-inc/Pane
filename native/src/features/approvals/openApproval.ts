import { router } from 'expo-router';

import { duoOpensApproval } from '../duo/duoStore';
import type { ApprovalStop } from './approvalWalk';
import type { ApprovalList } from './approvals';

/**
 * Opens an approval from Approvals. One on another machine switches the phone there first, with
 * Approvals under it again, so Back still goes to the list. On the Duo on its side, one on this machine opens beside the list.
 */
export function openFromApprovals({ id, machineKey }: ApprovalStop, list: ApprovalList, currentKey: string, how: 'push' | 'replace' = 'push'): void {
  if (machineKey === currentKey && duoOpensApproval(id)) return;
  const from = list === 'waiting' ? {} : { list };
  if (machineKey === currentKey) router.push({ pathname: '/approval/[notifyId]', params: { notifyId: id, ...from } });
  else router[how]({ pathname: '/open', params: { host: machineKey, notifyId: id, from: 'approvals', ...from } });
}
