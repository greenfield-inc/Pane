import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { OpenTextFile } from '../../../services/openTextFile';
import { readEditorFile } from './editorFileIo';
import { fileEditorReducer, initialFileEditorState, type FileEditorState } from './fileEditorState';

const file = { name: 'a.ts', path: 'src/a.ts', isDirectory: false };
const image = { name: 'logo.png', path: 'assets/logo.png', isDirectory: false };

let text: OpenTextFile;
beforeAll(async () => {
  const opened = await readEditorFile('pane', 'src/a.ts');
  if (opened.kind === 'text') text = opened.text;
});
vi.stubGlobal('window', { electronAPI: { invoke: async () => ({ success: true, content: 'hello' }) }, addEventListener: () => {} });

function loading(): FileEditorState {
  return fileEditorReducer({ ...initialFileEditorState, error: 'old', gitStatus: 'modified' }, { type: 'load-start' });
}

describe('fileEditorReducer', () => {
  it('load-start clears the previous error and git badge while loading', () => {
    expect(loading()).toMatchObject({ loading: true, error: null, gitStatus: 'clean' });
  });

  it('load-text selects the file with clean content and resets to edit mode', () => {
    const before = { ...loading(), viewMode: 'preview' as const };
    const next = fileEditorReducer(before, { type: 'load-text', file, text });
    expect(next).toMatchObject({
      selectedFile: file,
      text,
      viewMode: 'edit',
      loading: false,
      error: null,
    });
  });

  it('load-preview keeps the file selected read-only with no text', () => {
    const next = fileEditorReducer(loading(), { type: 'load-preview', previewKind: 'image', file: image });
    expect(next).toMatchObject({ selectedFile: image, text: null, loading: false, error: null });
  });

  it('a failed binary read still selects the file so the header shows the error', () => {
    const next = fileEditorReducer(loading(), { type: 'load-preview', previewKind: 'image', file: image, error: 'boom' });
    expect(next).toMatchObject({ selectedFile: image, error: 'boom', loading: false });
  });

  it('a failed text read reports the error without changing the selected file', () => {
    const before = fileEditorReducer(loading(), { type: 'load-text', file, text });
    const next = fileEditorReducer(fileEditorReducer(before, { type: 'load-start' }), { type: 'load-failed', message: 'nope' });
    expect(next).toMatchObject({ selectedFile: file, text, error: 'nope', loading: false });
  });

  it('error, git-status and view-mode are independent fields', () => {
    let state = fileEditorReducer(loading(), { type: 'load-text', file, text });
    state = fileEditorReducer(state, { type: 'error', message: 'save failed' });
    state = fileEditorReducer(state, { type: 'git-status', status: 'untracked' });
    state = fileEditorReducer(state, { type: 'view-mode', mode: 'preview' });
    expect(state).toMatchObject({ error: 'save failed', gitStatus: 'untracked', viewMode: 'preview', text });
    expect(fileEditorReducer(state, { type: 'error', message: null }).error).toBeNull();
  });
});
