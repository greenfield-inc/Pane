import { createRoot } from 'react-dom/client';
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

createRoot(document.getElementById('root')!).render(
  <DocumentFilePreview sessionId="test-session" filePath="reports/prices.csv" fileName="prices.csv" kind="table" />,
);
