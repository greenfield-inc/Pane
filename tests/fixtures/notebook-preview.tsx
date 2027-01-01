import { createRoot } from 'react-dom/client';
import { NotebookPreview } from '../../frontend/src/components/panels/editor/NotebookPreview';

declare global {
  interface Window { drawOutput: (data: Record<string, string>) => void }
}

const root = createRoot(document.getElementById('root')!);
window.drawOutput = data => root.render(
  <NotebookPreview content={JSON.stringify({ nbformat: 4, metadata: {}, cells: [{ cell_type: 'code', source: '1', outputs: [{ output_type: 'display_data', data }] }] })} />,
);
