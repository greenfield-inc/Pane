import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { EditorPanelState } from '../../shared/types/panels';
import { DocumentFilePreview } from '../../frontend/src/components/panels/editor/DocumentFilePreview';

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => channel === 'file:preview-url' ? 'https://preview.test/prices.csv' : undefined,
    events: {
      onSessionFilesChanged: (callback: (change: { sessionId: string; paths?: string[] }) => void) => {
        const changed = () => callback({ sessionId: 'test-session', paths: ['reports/prices.csv'] });
        window.addEventListener('file-changed', changed);
        return () => window.removeEventListener('file-changed', changed);
      },
    },
  },
});

/** A tab with the preview in it: another tab in front takes the preview away, and its saved state stays. */
function Tab() {
  const [state, setState] = useState<EditorPanelState>({ filePath: 'reports/prices.csv' });
  const [front, setFront] = useState(true);
  return <>
    <button type="button" onClick={() => setFront(!front)}>{front ? 'Another tab' : 'Back to the preview'}</button>
    <div style={{ height: 400 }}>
      {front && <DocumentFilePreview sessionId="test-session" filePath="reports/prices.csv" fileName="prices.csv" kind="table" initialState={state} onStateChange={next => setState(current => ({ ...current, ...next }))} />}
    </div>
  </>;
}

createRoot(document.getElementById('root')!).render(<Tab />);
