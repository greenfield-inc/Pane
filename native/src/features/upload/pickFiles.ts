import { File, type Directory } from 'expo-file-system';
import { ImageManipulator, type ImageRef, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import type { UploadFile } from '@shared/chunkedUpload';
import { bytesToBase64 } from '@shared/utils/base64';

import { CHAT_IMAGE_TYPES } from '../chatTab/chatComposer';
import { newReceivedFolder } from '../receive/discard';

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
    const files: PickedFile[] = [];
    for (const file of picked.result) files.push(file.uri.startsWith('content://') ? await namedCopy(file) : toPickedFile(file.uri, file.name, file.type));
    return files;
  }
  if (source === 'camera') {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error('Allow camera access in Settings to take a photo.');
  }
  const result = source === 'camera'
    ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 })
    : await ImagePicker.launchImageLibraryAsync(libraryOptions(['images', 'videos']));
  if (result.canceled) return [];
  return (await readablePhotos(result.assets)).map(assetFile);
}

/**
 * A file another Android app holds, as a copy among the received ones. Its address says nothing about
 * its name (`msf:1000001234`), and only a copy into a folder gets the name that app shows. One that
 * can't be copied goes from where it is, with an extension from its type.
 */
async function namedCopy(file: File): Promise<PickedFile> {
  let folder: Directory | undefined;
  try {
    folder = newReceivedFolder();
    await file.copy(folder);
    const [copy] = folder.list();
    if (copy instanceof File) return toPickedFile(copy.uri, copy.name, file.type);
  } catch {
    // Below, as it is.
  }
  try {
    folder?.delete();
  } catch {
    // The sweep takes it.
  }
  const extension = file.type === 'text/plain' ? 'txt' : /^\w+\/(\w{2,5})$/.exec(file.type ?? '')?.[1];
  return toPickedFile(file.uri, extension && !/\.\w+$/.test(file.name) ? `${file.name}.${extension}` : file.name, file.type);
}

/** The photo library picker as both pickers open it: several at once, each as stored. */
export function libraryOptions(mediaTypes: ImagePicker.MediaType[]): ImagePicker.ImagePickerOptions {
  return {
    mediaTypes,
    quality: 1,
    allowsMultipleSelection: true,
    selectionLimit: 0,
    // The stored file. 'Compatible' makes iOS re-encode an iPhone's HEVC video to H.264
    // before the picker returns, which takes minutes with nothing on screen.
    // Photos it would have made JPEG go through readablePhotos instead.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
  };
}

// Image formats agents and the chat read as they are.
const READABLE_IMAGE_TYPES = new Set<string>(CHAT_IMAGE_TYPES);

/**
 * The picked assets, with each photo stored in a format agents can't read (HEIC, ProRAW, TIFF)
 * as a JPEG. One at a time: a full-size photo takes about 50 MB to decode.
 */
export async function readablePhotos(assets: ImagePicker.ImagePickerAsset[]): Promise<ImagePicker.ImagePickerAsset[]> {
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

/** A file on the phone, by its address, ready to upload. One of a type the phone doesn't know (`''`, or null on iOS) goes as plain bytes. */
export function toPickedFile(uri: string, name: string, type: string | null | undefined): PickedFile {
  const file = new File(uri);
  const mimeType = type || 'application/octet-stream';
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

