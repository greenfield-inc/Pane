import { globSync, readFileSync } from 'node:fs';

import type { ReactElement } from 'react';
import { expect, it, vi } from 'vitest';

vi.mock('react-native-webview', () => ({ WebView: 'WebView' }));

import { WebView } from './WebView';

it('never lets a web page’s view set the status bar', () => {
  const drawn = WebView({ source: { html: '' } }) as ReactElement<{ autoManageStatusBarEnabled: boolean }>;
  expect(drawn.props.autoManageStatusBarEnabled).toBe(false);
});

it('is the only web view the app draws', () => {
  const own = globSync('src/**/*.tsx').filter(file => /import \{[^}]*\bWebView\b[^}]*\} from 'react-native-webview'/u.test(readFileSync(file, 'utf8')));
  expect(own.map(file => file.replaceAll('\\', '/'))).toEqual(['src/ui/WebView.tsx']);
});
