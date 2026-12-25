import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HeadlessFileTree } from '../../frontend/src/components/panels/editor/FileEditor';
import { matchPath, pathSearchSegments } from '../../shared/pathSearch';

// A worktree with plans/cows.html, AGENTS.md, CLAUDE.md and a gitignored .env. Opening a file moves
// the active editor path the way FileEditor does; an HTML file opens in the
// browser instead, so the active editor path stays put.
// The api folder's paths are written as file:list writes them on Windows.
const slashed = (path: string) => path.replace(/\\/g, '/');
const listing = new Map([
  ['', [
    { name: 'plans', path: 'plans', isDirectory: true },
    { name: 'AGENTS.md', path: 'AGENTS.md', isDirectory: false },
    { name: 'CLAUDE.md', path: 'CLAUDE.md', isDirectory: false },
    { name: '.env', path: '.env', isDirectory: false },
    { name: 'api', path: 'api', isDirectory: true },
  ]],
  ['plans', [{ name: 'cows.html', path: 'plans/cows.html', isDirectory: false }]],
  ['api', [{ name: 'deep', path: 'api\\deep', isDirectory: true }]],
  ['api/deep', [{ name: 'notes.txt', path: 'api\\deep\\notes.txt', isDirectory: false }]],
]);
Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, request: { path: string; pattern: string; filePath: string }) => {
      if (channel === 'file:list') return { success: true, files: listing.get(slashed(request.path)) ?? [] };
      // Main's search over every path git lists, opened folders or not.
      if (channel === 'file:search') {
        const segments = pathSearchSegments(request.pattern);
        const files = [...listing.values()].flat().filter(file => !file.path.startsWith('.env'))
          .map(file => ({ ...file, path: slashed(file.path) }))
          .map(file => ({ file, match: matchPath(file.path, segments) }))
          .filter(found => found.match !== null)
          .sort((a, b) => (a.match?.score ?? 0) - (b.match?.score ?? 0))
          .map(({ file }) => ({ path: file.path, isDirectory: file.isDirectory }));
        return { success: true, files };
      }
      if (channel === 'file:delete') {
        for (const [folder, files] of listing) listing.set(folder, files.filter(file => slashed(file.path) !== slashed(request.filePath)));
        return { success: true };
      }
      throw new Error(`Unexpected IPC: ${channel}`);
    },
  },
});

function Fixture() {
  const [activePath, setActivePath] = useState<string | null>(null);
  const [opened, setOpened] = useState<string[]>([]);
  return <>
    <output aria-label="Active editor path">{activePath ?? ''}</output>
    <output aria-label="Opened">{opened.join(',')}</output>
    <button type="button" onClick={() => { listing.get('')?.push({ name: '.env.local', path: '.env.local', isDirectory: false }); }}>An agent writes .env.local</button>
    <HeadlessFileTree
      sessionId="test-session"
      selectedPath={activePath}
      onFileSelect={(file) => {
        if (!file) return;
        setOpened(prev => [...prev, file.path]);
        if (!file.path.endsWith('.html')) setActivePath(file.path);
      }}
      onHtmlPreview={() => {}}
    />
  </>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
