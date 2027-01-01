import { useLocalSearchParams } from 'expo-router';

import { GroupPage } from '@/features/sessionGroups/GroupPage';

export default function GroupRoute() {
  const { groupId } = useLocalSearchParams<{ groupId: string }>();
  return <GroupPage groupId={groupId} />;
}
