import { join } from 'path';
import { Worker } from 'worker_threads';
import { buildSync } from 'esbuild';
import { expect } from 'vitest';
import { createCommandThread } from '../utils/commandThread';

const source = join(__dirname, '../utils/commandThread.ts');
const koffiFrom = join(__dirname, '../utils/windowsJobObject.ts');

export function buildCommandThread(outfile?: string): string {
  const { outputFiles } = buildSync({
    entryPoints: [source], bundle: true, platform: 'node', write: outfile !== undefined, outfile,
    define: { __filename: JSON.stringify(koffiFrom) },
  });
  return outputFiles?.[0].text ?? '';
}

/**
 * The command thread as the app runs it, from a compiled copy: tests run without a build, and
 * would otherwise start every command on their own thread. `stop` fails when the thread answered nothing.
 */
export function builtCommandThread() {
  const code = buildCommandThread();
  const workers: Worker[] = [];
  let answers = 0;
  const execute = createCommandThread(() => {
    const worker = new Worker(code, { eval: true, workerData: 'pane-commands' });
    worker.on('message', ({ type }: { type: string }) => { if (type === 'done' || type === 'failed') answers += 1; });
    workers.push(worker);
    return worker;
  });
  return {
    execute,
    workers,
    async stop() {
      await Promise.all(workers.map(worker => worker.terminate()));
      expect(answers).toBeGreaterThan(0);
    },
  };
}
