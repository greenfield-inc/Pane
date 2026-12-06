import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';

import { ScreenFocus } from '@/daemon';
import { useBoardTile } from '@/features/home/boardTile';
import { HomeScreen } from '@/features/home/HomeScreen';
import { NothingOpen } from '@/features/layout/NothingOpen';
import { useWideLayout } from '@/features/layout/wideLayout';

/**
 * The stack's root. On a phone it is Home, mounted under every screen it opens, whose lists read
 * again when it comes back into view. In a wide window Home is the docked column and this says
 * nothing is open. A link to one of Home's counts (`pane://home?tile=needs`, from a widget) arrives
 * as `tile` and selects it; a link to Recent (`pane://recent`) arrives as `sheet=recent` and opens
 * that sheet over Home, and one to New Pane (`pane://new?host=<computer>`) as `sheet=new`, which
 * opens New on Pane with that computer as `host`.
 */
export default function Home() {
  const focused = useIsFocused();
  const { tile, sheet, host } = useLocalSearchParams<{ tile?: string; sheet?: string; host?: string }>();
  const select = useBoardTile(state => state.select);
  useEffect(() => {
    if (tile !== 'all' && tile !== 'needs' && tile !== 'working' && tile !== 'pinned') return;
    select(tile);
    // Once: the count the person picks next stays picked.
    router.setParams({ tile: undefined });
  }, [tile, select]);
  useEffect(() => {
    if (sheet === 'recent') {
      router.setParams({ sheet: undefined });
      router.push('/recent');
    } else if (sheet === 'new') {
      router.setParams({ sheet: undefined, host: undefined });
      router.push({ pathname: '/new', params: host ? { kind: 'pane', host } : { kind: 'pane' } });
    }
  }, [sheet, host]);
  const wide = useWideLayout(state => state.wide);
  if (wide) return <NothingOpen />;
  return (
    <ScreenFocus value={focused}>
      <HomeScreen />
    </ScreenFocus>
  );
}
