import { useMainAreaHost } from './mainAreaHostStore';

/** The main area's host for the New Session page; `contents` gives it no box of its own. */
export function MainAreaHost() {
  const setHost = useMainAreaHost(state => state.setHost);
  return <div ref={setHost} className="contents" data-testid="main-area-host" />;
}
