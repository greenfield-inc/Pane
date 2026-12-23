import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// Unit tests run in Node: a test that reaches React Native or Expo mocks those modules.
export default defineConfig({
  resolve: {
    alias: [
      { find: '@shared', replacement: fileURLToPath(new URL('../shared', import.meta.url)) },
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      // Its ES build, compiled with the tests (`inline` below), so a test's React Native mock reaches it.
      // The bare name only: tests also import the library's own files by path.
      { find: /^react-native-marked$/u, replacement: fileURLToPath(new URL('./node_modules/react-native-marked/dist/module/index.js', import.meta.url)) },
    ],
  },
  test: {
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    server: { deps: { inline: [/react-native-marked/] } },
  },
});
