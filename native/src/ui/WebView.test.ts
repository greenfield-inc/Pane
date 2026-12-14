import { globSync, readFileSync } from 'node:fs';

import type { ReactElement } from 'react';
import { expect, it, vi } from 'vitest';

vi.mock('react-native-webview', () => ({ WebView: 'WebView' }));

import { WebView } from './WebView';

/** Takes something that runs from the library, under any name: its types are free to use. */
const takesLibrary = (source: string) =>
  /\b(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s*['"]react-native-webview\b/u.test(source) || /\b(?:import|require)\s*\(\s*['"]react-native-webview\b/u.test(source);

it('passes every setting on, and never lets a web page’s view set the status bar', () => {
  const given = { ref: { current: null }, testID: 'page', source: { html: 'hi' }, originWhitelist: ['about:*'], javaScriptEnabled: false, onMessage: () => undefined };
  const drawn = WebView({ ...given, autoManageStatusBarEnabled: true }) as ReactElement<object>;
  expect(drawn.props).toEqual({ ...given, autoManageStatusBarEnabled: false });
});

it('is the only web view the app draws', () => {
  for (const source of [
    "import { WebView } from 'react-native-webview';", "import {\n  WebView as Page,\n} from 'react-native-webview';", "import Page from 'react-native-webview';",
    "import * as Library from 'react-native-webview';", "export { WebView } from 'react-native-webview';", "export * from 'react-native-webview';",
    "import Page from 'react-native-webview/lib/WebView';", "const Page = require('react-native-webview');", "lazy(() => import('react-native-webview'));",
  ]) expect(takesLibrary(source), source).toBe(true);
  expect(takesLibrary("import { View } from 'react-native';\nimport type { WebViewMessageEvent } from 'react-native-webview';")).toBe(false);

  const own = globSync('src/**/*.{ts,tsx}').filter(file => !/\.test\.tsx?$/u.test(file) && takesLibrary(readFileSync(file, 'utf8')));
  expect(own.map(file => file.replaceAll('\\', '/'))).toEqual(['src/ui/WebView.tsx']);
});
