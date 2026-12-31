import { StringDecoder } from 'string_decoder';
import { parsePaneDaemonFrame, type PaneDaemonFrame } from '../../../shared/types/daemon';
import type { JsonValue } from '../../../shared/validation/boundaryDecoder';

const FRAME_DELIMITER = '\n';

export function encodePaneDaemonFrame(frame: PaneDaemonFrame): string {
  return `${JSON.stringify(frame)}${FRAME_DELIMITER}`;
}

export class PaneDaemonFrameDecoder {
  private buffer = '';
  private decoder = new StringDecoder('utf8');

  push(chunk: string | Buffer): PaneDaemonFrame[] {
    this.buffer += Buffer.isBuffer(chunk) ? this.decoder.write(chunk) : chunk;

    const frames: PaneDaemonFrame[] = [];
    let offset = 0;
    try {
      let delimiterIndex = this.buffer.indexOf(FRAME_DELIMITER);
      while (delimiterIndex !== -1) {
        const rawFrame = this.buffer.slice(offset, delimiterIndex);
        offset = delimiterIndex + FRAME_DELIMITER.length;

        if (rawFrame.trim().length > 0) {
          frames.push(this.parseFrame(rawFrame));
        }

        delimiterIndex = this.buffer.indexOf(FRAME_DELIMITER, offset);
      }
    } finally {
      // A bad frame is consumed too, so the frames after it can still be read.
      this.buffer = this.buffer.slice(offset);
    }

    return frames;
  }

  finish(): void {
    this.buffer += this.decoder.end();

    if (this.buffer.trim().length > 0) {
      throw new Error('Incomplete Pane daemon frame at end of stream');
    }

    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
  }

  pendingBuffer(): string {
    return this.buffer;
  }

  private parseFrame(rawFrame: string): PaneDaemonFrame {
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(rawFrame);
    } catch (error) {
      throw new Error(
        `Failed to parse Pane daemon frame: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    try {
      return parsePaneDaemonFrame(parsed);
    } catch {
      throw new Error('Failed to parse Pane daemon frame: frame does not match Pane daemon protocol');
    }
  }
}
