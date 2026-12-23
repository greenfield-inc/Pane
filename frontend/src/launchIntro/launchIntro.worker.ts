/**
 * Draws the launch off the main thread, on the canvas launchIntro.ts hands over: the app's code
 * loading and mounting underneath can't stall a frame. Messages are `LaunchWorkerInput`; it answers
 * with `LaunchWorkerOutput`.
 */
import { LaunchSurface } from './launchSurface';
import type { LaunchWorkerInput, LaunchWorkerOutput } from './launchWorkerProtocol';

const send = (message: LaunchWorkerOutput) => postMessage(message);
// Chromium gives dedicated workers requestAnimationFrame, in step with the display.
const hasFrames = 'requestAnimationFrame' in globalThis;
const schedule = (callback: () => void) => {
  if (hasFrames) requestAnimationFrame(callback);
  else setTimeout(callback, 16);
};
let surface: LaunchSurface | null = null;

addEventListener('message', ({ data }: MessageEvent<LaunchWorkerInput>) => {
  try {
    switch (data.type) {
      case 'start': {
        const ctx = data.canvas.getContext('2d');
        if (!ctx) throw new Error('No 2D context on the launch canvas');
        surface = new LaunchSurface(ctx, data.size, data.mode, data.reducedMotion, schedule, {
          onFirstFrame: () => send({ type: 'first-frame' }),
          onLeaving: () => send({ type: 'leaving' }),
          onDone: () => {
            send({ type: 'done' });
            close();
          },
        });
        surface.start();
        break;
      }
      case 'resize':
        surface?.resize(data.size);
        break;
      case 'skip':
        surface?.skip();
        surface?.start();
        break;
      case 'seek':
        surface?.seek(data.elapsed);
        // The frame commits at the end of this task; answer once it has.
        schedule(() => send({ type: 'sought', elapsed: data.elapsed }));
        break;
    }
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
});
