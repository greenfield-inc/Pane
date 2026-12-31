import {
  REMOTE_SCREEN_KEY_FLAG,
  REMOTE_SCREEN_PICTURE_HEADER_BYTES,
  type RemoteScreenClientMessage,
  type RemoteScreenSharpness,
} from '../types/remoteScreen';

export interface ScreenPicturesOptions {
  canvas: HTMLCanvasElement;
  send(message: RemoteScreenClientMessage): void;
  /** Asked for again when a broken stream starts over. */
  sharpness(): RemoteScreenSharpness;
  /** The first picture, or one of another size, is about to be drawn. */
  resized(size: { w: number; h: number }): void;
  /** A picture was drawn; `captured` is when the computer filmed it, by its own clock. */
  drawn?(captured: number): void;
}

/**
 * Plays a computer's screen onto a canvas with WebCodecs and acknowledges each picture, for the
 * phone's page (native/screen-web/page.ts) and the desktop's tab. Only the newest picture is drawn.
 */
export function createScreenPictures({ canvas, send, sharpness, resized, drawn }: ScreenPicturesOptions) {
  const context = canvas.getContext('2d', { alpha: false, desynchronized: true });
  /** When each picture still being decoded was filmed, by its number. */
  const captured = new Map<number, number>();
  let decoder: VideoDecoder | null = null;
  let configured = '';
  let newest: VideoFrame | null = null;
  let newestCaptured = 0;
  let drawScheduled = false;
  let size = { w: 0, h: 0 };

  function draw(): void {
    drawScheduled = false;
    const frame = newest;
    if (!frame || !context) return;
    newest = null;
    if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
      canvas.width = frame.displayWidth;
      canvas.height = frame.displayHeight;
    }
    context.drawImage(frame, 0, 0);
    frame.close();
    drawn?.(newestCaptured);
  }

  function configure(avcC: Uint8Array<ArrayBuffer>): void {
    const key = Array.from(avcC).join(',');
    if (key === configured && decoder?.state === 'configured') return;
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = new VideoDecoder({
      output: (frame) => {
        newest?.close();
        newest = frame;
        newestCaptured = captured.get(frame.timestamp) ?? 0;
        captured.delete(frame.timestamp);
        send({ t: 'ack', seq: frame.timestamp });
        if (!drawScheduled) {
          drawScheduled = true;
          requestAnimationFrame(draw);
        }
      },
      // A broken stream asks for a fresh start, which begins with a key picture.
      error: () => {
        configured = '';
        send({ t: 'set', sharpness: sharpness() });
      },
    });
    const hex = (value: number) => value.toString(16).padStart(2, '0');
    decoder.configure({
      codec: `avc1.${hex(avcC[1])}${hex(avcC[2])}${hex(avcC[3])}`,
      description: avcC,
      optimizeForLatency: true,
      hardwareAcceleration: 'prefer-hardware',
    });
    configured = key;
  }

  return {
    /** One binary message from the computer: a picture behind its header (shared/types/remoteScreen.ts). */
    show(data: ArrayBuffer): void {
      const bytes = new DataView(data);
      const seq = bytes.getUint32(0, true);
      const width = bytes.getUint16(4, true);
      const height = bytes.getUint16(6, true);
      const key = (bytes.getUint8(20) & REMOTE_SCREEN_KEY_FLAG) !== 0;
      const avcLength = bytes.getUint16(21, true);
      if (key) configure(new Uint8Array(data, REMOTE_SCREEN_PICTURE_HEADER_BYTES, avcLength));
      if (!decoder || decoder.state !== 'configured') return;
      if (width !== size.w || height !== size.h) {
        size = { w: width, h: height };
        canvas.width = width;
        canvas.height = height;
        resized(size);
      }
      captured.set(seq, bytes.getFloat64(8, true));
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: seq, data: new Uint8Array(data, REMOTE_SCREEN_PICTURE_HEADER_BYTES + avcLength) }));
    },
    /** The stream ended. The canvas keeps its last picture, and `show` can start again. */
    close(): void {
      if (decoder && decoder.state !== 'closed') decoder.close();
      decoder = null;
      configured = '';
      newest?.close();
      newest = null;
      captured.clear();
    },
  };
}
