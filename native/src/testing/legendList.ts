import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { ComponentType } from 'react';

import { loadNative } from './fabric';

/** Legend List's own native build, to draw on the renderer `loadFabric` gives. Load that one first. `ScrollView` stands in for the phone's. */
export function loadLegendList(ScrollView: unknown = 'RCTView'): ComponentType<Record<string, unknown>> {
  const here = createRequire(import.meta.url);
  const file = path.join(path.dirname(here.resolve('@legendapp/list/react-native')), 'react-native.js');
  const Animated = { View: 'RCTView', ScrollView, Value: class { setValue() { /* nothing moves here */ } }, event: () => () => undefined, createAnimatedComponent: (component: unknown) => component };
  const list = loadNative('Legend List', readFileSync(file, 'utf8'), {
    react: here('react'),
    'use-sync-external-store/shim': createRequire(file)('use-sync-external-store/shim'),
    'react-native': {
      Animated, View: 'RCTView', Text: 'RCTView', ScrollView, RefreshControl: 'RCTView',
      Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default },
      PixelRatio: { get: () => 3 }, StyleSheet: { flatten: (style: unknown) => Object.assign({}, ...[style].flat(5)), create: (styles: unknown) => styles },
      Dimensions: { get: () => ({ width: 402, height: 874 }) }, I18nManager: { isRTL: false },
    },
  });
  return list.LegendList as ComponentType<Record<string, unknown>>;
}
