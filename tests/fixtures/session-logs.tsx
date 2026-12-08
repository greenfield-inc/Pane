import { createRoot } from 'react-dom/client';
import { LogsView } from '../../frontend/src/components/panels/logPanel/LogsView';
import { ThemeContext, type ThemeContextType } from '../../frontend/src/contexts/themeContextValue';
import '../../frontend/src/index.css';

// The Logs panel alone, in the dark theme, for session "logs-test". The page that loads this
// (tests/session-logs.spec.ts) sets window.electronAPI first; its log events arrive through
// window.emitLog and window.clearLogs.
// SAFETY: LogsView reads only the palette name from the theme.
const theme = { theme: 'dark' } as ThemeContextType;
createRoot(document.getElementById('logs')!).render(
  <ThemeContext.Provider value={theme}>
    <LogsView sessionId="logs-test" isVisible />
  </ThemeContext.Provider>,
);
