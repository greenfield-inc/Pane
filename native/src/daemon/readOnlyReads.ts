import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { isReadOnlyProfile } from '@/auth/access';

import { answerUnlessRefused } from './readOnlyAnswers';

/** Reads a channel, or answers it here when this phone is paired Read only with the computer and it would refuse (readOnlyAnswers.ts). */
export function readUnlessRefused<T>(profile: RemotePaneConnectionProfile, channel: string, read: () => Promise<T>): Promise<T> {
  return answerUnlessRefused(isReadOnlyProfile(profile), channel, read);
}
