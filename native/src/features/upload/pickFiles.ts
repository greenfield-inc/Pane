import { File } from 'expo-file-system';
import { ImageManipulator, type ImageRef, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import type { UploadFile } from '@shared/chunkedUpload';
import { bytesToBase64 } from '@shared/utils/base64';
import { extensionForType } from '@shared/utils/documentFile';

import { CHAT_IMAGE_TYPES } from '../chatTab/chatComposer';

export type AttachSource = 'photos' | 'camera' | 'files';

/** A picked file plus what the receipt shows. */
export interface PickedFile extends UploadFile {
  uri: string;
  isImage: boolean;
}

/** Opens the picker for `source`. Resolves to no files when the person cancels. */
export async function pickFiles(source: AttachSource): Promise<PickedFile[]> {
  if (source === 'files') {
    const picked = await File.pickFileAsync({ multipleFiles: true });
    if (picked.canceled) return [];
    return picked.result.map((file, index) => toPickedFile(file.uri, pickedName(file, index), file.type || 'application/octet-stream'));
  }
  if (source === 'camera') {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error('Allow camera access in Settings to take a photo.');
  }
  const result = source === 'camera'
    ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 })
    : await ImagePicker.launchImageLibraryAsync(LIBRARY_OPTIONS);
  if (result.canceled) return [];
  return (await readablePhotos(result.assets)).map(assetFile);
}

/**
 * What a picked file is called. Android gives an address, not a name: it can end in the file's path
 * (`primary:Documents/report.pdf`) or in a bare number (`msf:1000000033`). One without a file name is
 * called by its place in the pick and its type. Expo tells the name another app shows only by writing
 * a file under it, which would let that app choose where on the phone it lands.
 */
function pickedName(file: File, index: number): string {
  if (!file.uri.startsWith('content://')) return file.name;
  const name = file.name.slice(file.name.lastIndexOf(':') + 1);
  if (/.\.[a-z0-9]{1,10}$/iu.test(name)) return name;
  const extension = extensionForType(file.type);
  return `file-${index + 1}${extension ? `.${extension}` : ''}`;
}

/** Photos and videos, several at once, each as stored. */
const LIBRARY_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images', 'videos'],
  quality: 1,
  allowsMultipleSelection: true,
  selectionLimit: 0,
  // The stored file. 'Compatible' makes iOS re-encode an iPhone's HEVC video to H.264
  // before the picker returns, which takes minutes with nothing on screen.
  // Photos it would have made JPEG go through readablePhotos instead.
  preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
};

// Image formats agents and the chat read as they are.
const READABLE_IMAGE_TYPES = new Set<string>(CHAT_IMAGE_TYPES);

/**
 * The picked assets, with each photo stored in a format agents can't read (HEIC, ProRAW, TIFF)
 * as a JPEG. One at a time: a full-size photo takes about 50 MB to decode.
 */
async function readablePhotos(assets: ImagePicker.ImagePickerAsset[]): Promise<ImagePicker.ImagePickerAsset[]> {
  const readable: ImagePicker.ImagePickerAsset[] = [];
  for (const asset of assets) {
    const mimeType = asset.mimeType?.toLowerCase();
    if (asset.type === 'video' || !mimeType?.startsWith('image/') || READABLE_IMAGE_TYPES.has(mimeType)) {
      readable.push(asset);
      continue;
    }
    const context = ImageManipulator.manipulate(asset.uri);
    let rendered: ImageRef | undefined;
    try {
      rendered = await context.renderAsync();
      const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
      const fileName = asset.fileName ? `${asset.fileName.replace(/\.[^.]*$/u, '')}.jpg` : undefined;
      readable.push({ ...asset, uri: saved.uri, width: saved.width, height: saved.height, mimeType: 'image/jpeg', fileName, fileSize: undefined });
    } catch {
      // One photo that won't decode still leaves the rest of the pick: it goes as picked.
      readable.push(asset);
    } finally {
      // Free the decoded bitmap now rather than whenever Hermes collects it.
      rendered?.release();
      context.release();
    }
  }
  return readable;
}

/** A photo or video from the library or camera, ready to upload. */
function assetFile(asset: ImagePicker.ImagePickerAsset): PickedFile {
  return toPickedFile(
    asset.uri,
    asset.fileName ?? defaultName(asset.uri, asset.type),
    asset.mimeType ?? (asset.type === 'video' ? 'video/quicktime' : 'image/jpeg'),
  );
}

/** A file on the phone, by its `file://` path, ready to upload. */
export function toPickedFile(uri: string, name: string, mimeType: string): PickedFile {
  const file = new File(uri);
  return {
    uri,
    name,
    mimeType,
    size: file.size,
    md5: file.md5 ?? '',
    isImage: mimeType.startsWith('image/'),
    read: async (offset, length) => {
      const handle = file.open();
      try {
        handle.offset = offset;
        return bytesToBase64(handle.readBytes(length));
      } finally {
        handle.close();
      }
    },
  };
}

function defaultName(uri: string, type: ImagePicker.ImagePickerAsset['type']): string {
  return uri.split('/').pop() || (type === 'video' ? 'video.mov' : 'photo.jpg');
}

