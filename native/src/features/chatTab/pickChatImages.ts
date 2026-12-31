import { File } from 'expo-file-system';
import type { ImagePickerAsset } from 'expo-image-picker';

import { assetFile, pickAssets, pickFiles, type AttachSource, type PickedFile } from '../upload/pickFiles';
import type { ChatDraftImage } from './chatComposer';
import { routeAttachments, type AttachmentCandidate, type AttachmentRoutes, type ChatAttachments } from './routeAttachments';

/** Images picked for a chat message, plus why any picked image was left out. */
export interface PickedChatImages {
  images: ChatDraftImage[];
  /** Videos picked, to copy to the host: an agent can't take a video inline. */
  videos?: PickedFile[];
  problem?: string;
}

/**
 * Opens the photo library for images to attach, and videos too when `videos` is set.
 * Resolves to nothing when the person cancels.
 */
export async function pickChatImages({ videos = false }: { videos?: boolean } = {}): Promise<PickedChatImages> {
  const assets = await pickAssets('photos', videos ? ['images', 'videos'] : ['images']);
  const { images, problem } = await routeAttachments(assets.filter(asset => asset.type !== 'video').map(fromAsset), { inlineImages: true, files: false });
  return { images, videos: assets.filter(asset => asset.type === 'video').map(assetFile), problem };
}

/**
 * Opens `source` (Photos, Camera or Files) for a chat or New Session, and splits what was picked
 * into images for the message and files to copy to the host. Resolves to nothing when the person cancels.
 */
export async function pickChatAttachments(source: AttachSource, routes: AttachmentRoutes): Promise<ChatAttachments> {
  const picked = source === 'files'
    ? (await pickFiles('files')).map(fromFile)
    : (await pickAssets(source, routes.files ? ['images', 'videos'] : ['images'])).map(fromAsset);
  return routeAttachments(picked, routes);
}

function fromAsset(asset: ImagePickerAsset): AttachmentCandidate {
  const file = new File(asset.uri);
  return {
    id: asset.assetId ?? asset.uri,
    uri: asset.uri,
    name: asset.fileName ?? (asset.type === 'video' ? 'A video' : 'An image'),
    mimeType: asset.mimeType ?? (asset.type === 'video' ? 'video/quicktime' : 'image/jpeg'),
    // A picker that couldn't tell the size reports none, or 0.
    size: asset.fileSize || file.size,
    read: () => file.base64(),
    upload: () => assetFile(asset),
  };
}

function fromFile(file: PickedFile): AttachmentCandidate {
  return { id: file.uri, uri: file.uri, name: file.name, mimeType: file.mimeType, size: file.size, read: () => new File(file.uri).base64(), upload: () => file };
}
