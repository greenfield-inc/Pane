import { imageOf } from './chatTabPresentation';
import type { AgentChatMessage } from './types/agentChat';
import { shownImageSize, type ImageSize } from './utils/imageSize';

/** A picture in a sent message. */
export interface ChatPicture { src: string; data: string }

/** What a sent message shows, in its order: text, and each run of pictures together. */
export type SentPart = { text: string } | { pictures: ChatPicture[] };

export function sentParts({ parts }: AgentChatMessage): SentPart[] {
  const shown: SentPart[] = [];
  for (const part of parts) {
    if (part.type === 'text') shown.push({ text: part.text });
    const image = part.type === 'content' ? imageOf(part.content) : undefined;
    if (!image) continue;
    const picture = { src: `data:${image.mimeType};base64,${image.data}`, data: image.data };
    const last = shown.at(-1);
    if (last && 'pictures' in last) last.pictures.push(picture);
    else shown.push({ pictures: [picture] });
  }
  return shown;
}

/** Every picture of a message, for the viewer to walk. */
export const picturesOf = (parts: readonly SentPart[]): ChatPicture[] => parts.flatMap(part => 'pictures' in part ? part.pictures : []);

/** A long screenshot is still wide enough to press. */
const NARROWEST = 44;

/** The box one picture is shown whole in, known before it loads, so nothing moves when it does. */
export function pictureBox({ data }: ChatPicture, most: ImageSize): ImageSize {
  const size = shownImageSize(data);
  if (!size?.width || !size.height) return most;
  const scale = Math.min(1, most.width / size.width, most.height / size.height);
  return { width: Math.max(NARROWEST, Math.round(size.width * scale)), height: Math.max(NARROWEST, Math.round(size.height * scale)) };
}
