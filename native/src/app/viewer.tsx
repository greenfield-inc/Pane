import { useLocalSearchParams } from 'expo-router';

import { FileViewerScreen } from '@/features/sessionFiles/FileViewerScreen';

/** One file full screen, over the Session or the approval it was opened from. */
export default function ViewerRoute() {
  const { sessionId, notifyId, file } = useLocalSearchParams<{ sessionId?: string; notifyId?: string; file: string }>();
  return <FileViewerScreen sessionId={sessionId} notifyId={notifyId} file={file} />;
}
