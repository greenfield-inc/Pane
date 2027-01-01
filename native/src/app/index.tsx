import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';

import { ScreenFocus } from '@/daemon';
import { HomeScreen } from '@/features/home/HomeScreen';
import { useDuo } from '@/features/duo/duoStore';
import { DuoToday } from '@/features/duo/DuoToday';
import { useHomeView } from '@/features/home/homeView';
import { NothingOpen } from '@/features/layout/NothingOpen';
import { useWideLayout } from '@/features/layout/wideLayout';

/**
 * The stack's root. On a phone it is Home, mounted under every screen it opens, whose lists read
 * again when it comes back into view. In a wide window Home is the docked column and this says
 * nothing is open. A widget's link to a count (`pane://home?tile=needs`) arrives as `tile`: needs opens
 * Approvals, pinned opens Panes, and working and all pick Home's filter; a link to Recent (`pane://recent`) arrives as `sheet=recent` and opens
 * that sheet over Home, and one to New Session (`pane://new?host=<computer>`) as `sheet=new`, which
 * opens New on Pane with that computer as `host`.
 */
export default function Home() {
  const focused = useIsFocused();
  const { tile, sheet, host } = useLocalSearchParams<{ tile?: string; sheet?: string; host?: string }>();
  const setFilter = useHomeView(state => state.setFilter);
  const setQuery = useHomeView(state => state.setQuery);
  useEffect(() => {
    if (tile !== 'all' && tile !== 'needs' && tile !== 'working' && tile !== 'pinned') return;
    // Once: coming back to Home doesn't open it again.
    router.setParams({ tile: undefined });
    if (tile === 'needs') router.push('/approvals');
    else if (tile === 'pinned') router.push('/panes');
    else {
      // An old search would hide what the link counts.
      setQuery('');
      setFilter(tile);
    }
  }, [tile, setFilter, setQuery]);
  useEffect(() => {
    if (sheet === 'recent') {
      router.setParams({ sheet: undefined });
      router.push('/recent');
    } else if (sheet === 'new') {
      router.setParams({ sheet: undefined, host: undefined });
      router.push({ pathname: '/new', params: host ? { kind: 'session', host } : { kind: 'session' } });
    }
  }, [sheet, host]);
  const wide = useWideLayout(state => state.wide);
  // The unfolded Duo on its side shows what waits on you and what is working instead.
  const duo = useDuo(state => state.active);
  if (duo) return <DuoToday />;
  if (wide) return <NothingOpen />;
  return (
    <ScreenFocus value={focused}>
      <HomeScreen />
    </ScreenFocus>
  );
}
