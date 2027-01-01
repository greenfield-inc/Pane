import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FileEditorView } from '../../frontend/src/components/panels/editor/FileEditorView';
import { ThemeContext } from '../../frontend/src/contexts/themeContextValue';
import type { JsonValue } from '../../shared/validation/boundaryDecoder';
import { DEFAULT_APPEARANCE } from '../../shared/types/appearance';

declare global {
  interface Window { paneHost: (channel: string, args: JsonValue[]) => Promise<JsonValue> }
}

// The spec answers with the real file commands on a real folder (tests/safe-saving.spec.ts).
Object.assign(window, {
  electronAPI: { invoke: (channel: string, ...args: JsonValue[]) => window.paneHost(channel, args) },
});

function Fixture() {
  const [open, setOpen] = useState(true);
  return <ThemeContext.Provider value={{ theme: 'light', appearance: DEFAULT_APPEARANCE, prefersDark: false, activeSystemSlot: undefined, highContrast: false, setTheme: async () => {}, setAppearance: async () => {} }}>
    <button onClick={() => setOpen(value => !value)}>Toggle tab</button>
    {open && <FileEditorView sessionId="pane-1" filePath="app.ts" />}
  </ThemeContext.Provider>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
