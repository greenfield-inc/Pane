import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LogsView } from '../../frontend/src/components/panels/logPanel/LogsView';
import { ThemeContext, type ThemeContextType } from '../../frontend/src/contexts/themeContextValue';
import '../../frontend/src/index.css';

// The Logs panel alone, in the dark theme, for session "logs-test". The page that loads this
// (tests/session-logs.spec.ts) sets window.electronAPI first; its log events arrive through
// window.emitLog and window.clearLogs, and a "show-logs" event says whether the tab is in view.
// SAFETY: LogsView reads only themeRevision from the theme, as an effect dependency, and
// undefined is a stable one. Its colours come from the CSS variables of the page's dark class.
const theme = { theme: 'dark' } as ThemeContextType;
function Logs() {
  const [isVisible, setVisible] = useState(true);
  useEffect(() => {
    // SAFETY: the spec sends this event with a boolean detail.
    const show = (event: Event) => setVisible((event as CustomEvent<boolean>).detail);
    window.addEventListener('show-logs', show);
    return () => window.removeEventListener('show-logs', show);
  }, []);
  return <LogsView panelId="logs-test-panel" sessionId="logs-test" isVisible={isVisible} />;
}
createRoot(document.getElementById('logs')!).render(<ThemeContext.Provider value={theme}><Logs /></ThemeContext.Provider>);
