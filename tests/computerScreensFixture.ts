import type { Page } from '@playwright/test';
import type { ComputerScreenAnswer, ComputerScreenEvent, ComputerScreenInput, ComputerScreensApi } from '../shared/types/computerScreen';
import type { MachineState } from '../shared/types/machineConnections';

declare global {
  interface Window {
    /** The stand-in computers: what they answer, and what Pane sent them, in order. */
    standIn: {
      answers: Record<string, ComputerScreenAnswer>;
      log: string[];
      sent: ComputerScreenInput[];
      say(event: ComputerScreenEvent): void;
    };
  }
}

export function computer(id: string, label: string, change: Partial<MachineState> = {}): MachineState {
  return { id, label, kind: 'remote', status: 'online', offlineSince: null, installId: `install-${id}`, mine: true, ...change };
}

/**
 * Stand-in computers for `electronAPI.computerScreens`. Each open one sends ten pictures a second of a made-up
 * desktop with a counter; the test's VideoDecoder paints them, as the browser under test has no H.264.
 * Install it after the Electron API mock.
 */
export async function installStandInComputers(page: Page, answers: Record<string, ComputerScreenAnswer> = {}): Promise<void> {
  await page.addInitScript((initial) => {
    const listeners = new Set<(event: ComputerScreenEvent) => void>();
    const playing = new Map<string, ReturnType<typeof setInterval>>();
    const ready: ComputerScreenAnswer = { state: 'open', permissions: { screenRecording: true, accessibility: true } };
    const standIn: Window['standIn'] = { answers: { ...initial }, log: [], sent: [], say: event => listeners.forEach(listener => listener(event)) };
    window.standIn = standIn;
    const stop = (machineId: string) => { clearInterval(playing.get(machineId)); playing.delete(machineId); };
    let seq = 0;
    const picture = () => {
      const data = new ArrayBuffer(23 + 4);
      const view = new DataView(data);
      seq += 1;
      view.setUint32(0, seq, true);
      view.setUint16(4, 1600, true);
      view.setUint16(6, 1000, true);
      view.setUint8(20, 1);
      view.setUint16(21, 4, true);
      return data;
    };
    const api: ComputerScreensApi = {
      check: async machineId => standIn.answers[machineId] ?? ready,
      open: async (machineId, takeOver) => {
        standIn.log.push(`open ${machineId}${takeOver ? ' take over' : ''}`);
        stop(machineId);
        const answer = standIn.answers[machineId] ?? ready;
        if (answer.state === 'refused' || (answer.state === 'used' && !takeOver)) return answer;
        playing.set(machineId, setInterval(() => standIn.say({ machineId, t: 'picture', data: picture() }), 100));
        return ready;
      },
      close: machineId => { standIn.log.push(`close ${machineId}`); stop(machineId); },
      send: (_machineId, input) => { if (input.t !== 'ack' && input.t !== 'move') standIn.sent.push(input); },
      keys: (machineId, on) => { standIn.log.push(`keys ${machineId} ${on ? 'on' : 'off'}`); },
      paste: machineId => { standIn.log.push(`paste ${machineId}`); },
      onEvent: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    window.electronAPI.computerScreens = api;

    const desk = new OffscreenCanvas(1600, 1000);
    const paint = (count: number) => {
      const draw = desk.getContext('2d')!;
      const sky = draw.createLinearGradient(0, 0, 0, 1000);
      sky.addColorStop(0, '#4f6d9c'); sky.addColorStop(0.6, '#d9a184'); sky.addColorStop(1, '#273a55');
      const box = (x: number, y: number, w: number, h: number, fill: string, radius = 0) => { draw.fillStyle = fill; draw.beginPath(); draw.roundRect(x, y, w, h, radius); draw.fill(); };
      const text = (value: string, x: number, y: number, fill: string, font: string) => { draw.fillStyle = fill; draw.font = font; draw.fillText(value, x, y); };
      draw.fillStyle = sky; draw.fillRect(0, 0, 1600, 1000);
      box(0, 0, 1600, 30, 'rgba(255,255,255,.75)');
      text('Preview   File   Edit   View   Window   Help', 24, 21, '#222', '600 16px sans-serif');
      box(120, 130, 700, 480, '#1d2636', 14);
      ['$ pnpm test checkout', 'checkout.spec.ts', '  apply discount      18 ms', '  update total        12 ms', '  stop double orders  20 ms', 'Tests  3 passed', `Pictures ${count}`]
        .forEach((line, index) => text(line, 150, 200 + index * 54, index === 5 ? '#8fd19e' : '#dfe6f2', '26px monospace'));
      box(960, 200, 500, 560, '#ffffff', 14);
      text('Your bag', 1000, 280, '#1c1c1c', '600 38px sans-serif');
      text('Trail runner', 1000, 360, '#333', '26px sans-serif'); text('$128', 1370, 360, '#333', '26px sans-serif');
      text('Wool socks', 1000, 420, '#333', '26px sans-serif'); text('$24', 1385, 420, '#333', '26px sans-serif');
      text('Total', 1000, 560, '#1c1c1c', '600 28px sans-serif'); text('$129.20', 1335, 560, '#1c1c1c', '600 28px sans-serif');
      box(1000, 640, 420, 70, '#17503f', 10);
      text('Pay $129.20', 1130, 685, '#fff', '600 26px sans-serif');
    };
    class PaintedDecoder {
      state: CodecState = 'unconfigured';
      constructor(private readonly init: VideoDecoderInit) {}
      configure() { this.state = 'configured'; }
      decode(chunk: EncodedVideoChunk) {
        paint(chunk.timestamp);
        this.init.output(new VideoFrame(desk, { timestamp: chunk.timestamp }));
      }
      close() { this.state = 'closed'; }
    }
    Object.defineProperty(window, 'VideoDecoder', { configurable: true, value: PaintedDecoder });
  }, answers);
}
