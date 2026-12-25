import { defineConfig } from 'vitest/config';
import path from 'path';
import TimedSequencer from './src/test/timedSequencer';
import { DEFAULT_WAIT_TIMEOUT_MS } from './src/test/waitTimeout';

export default defineConfig({
  plugins: [{
    name: 'terminal-panel-manager-test-dependency',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === './panelManager' && importer?.endsWith('/src/services/terminalPanelManager.ts')) {
        return path.resolve(__dirname, './src/test/setup.ts');
      }
      return null;
    },
  }],
  test: {
    globals: true,
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/',
        'dist/',
        '**/*.d.ts',
        '**/*.config.*',
        '**/test/**',
        'src/index.ts',
        'src/preload.ts',
      ]
    },
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    expect: { poll: { timeout: DEFAULT_WAIT_TIMEOUT_MS } },
    // One worker runs many files in turn; src/test/setup.ts resets modules and
    // fails any file that leaves process state behind. File order is shuffled
    // so a file that depends on another's leftovers fails too; the run prints
    // its seed. The sequencer does the shuffling, and splits `--shard` by time.
    isolate: false,
    sequence: { shuffle: { files: true, tests: false }, sequencer: TimedSequencer },
    // Vitest 2 starts a worker for every core before the first file, even for one file.
    // From one, it adds a worker for each file that waits, up to the same limit.
    poolOptions: { forks: { minForks: 1 } },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      electron: path.resolve(__dirname, './src/test/setup.ts'),
    },
  },
});
