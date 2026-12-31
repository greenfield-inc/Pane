import { beforeEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  picked: [] as Record<string, unknown>[],
  /** What the document picker answers. */
  documents: { canceled: true, result: null } as { canceled: boolean; result: { uri: string; name: string; type: string }[] | null },
  cameraAllowed: true,
  converted: [] as string[],
  undecodable: false,
  released: [] as string[],
}));

vi.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Automatic: 'automatic', Compatible: 'compatible', Current: 'current' },
  launchImageLibraryAsync: () => Promise.resolve(phone.picked.length ? { canceled: false, assets: phone.picked } : { canceled: true, assets: null }),
  requestCameraPermissionsAsync: () => Promise.resolve({ granted: phone.cameraAllowed }),
  launchCameraAsync: () => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///camera/1.jpg', mimeType: 'image/jpeg', type: 'image' }] }),
}));
vi.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: (uri: string) => ({
      release: () => phone.released.push('context'),
      renderAsync: () => Promise.resolve({
        release: () => phone.released.push('image'),
        saveAsync: () => {
          if (phone.undecodable) return Promise.reject(new Error('Could not decode the image'));
          phone.converted.push(uri);
          return Promise.resolve({ uri: 'file:///cache/converted.jpg', width: 4032, height: 3024 });
        },
      }),
    }),
  },
}));
vi.mock('expo-file-system', () => ({
  File: class {
    static pickFileAsync = () => Promise.resolve(phone.documents);
    size = 1000;
    md5 = 'md5';
    constructor(readonly uri: string) {}
    base64() { return Promise.resolve('AAAA'); }
  },
}));

const { pickFiles } = await import('./pickFiles');
const { pickChatImages } = await import('../chatTab/pickChatImages');

const video = { uri: 'file:///picker/IMG_4821.MOV', fileName: 'IMG_4821.MOV', mimeType: 'video/quicktime', type: 'video' };
const heic = { uri: 'file:///picker/IMG_4823.HEIC', fileName: 'IMG_4823.HEIC', mimeType: 'image/heic', type: 'image', fileSize: 12_000_000 };
const png = { uri: 'file:///picker/shot.png', fileName: 'shot.png', mimeType: 'image/png', type: 'image', fileSize: 1000 };

beforeEach(() => {
  phone.converted.length = 0;
  phone.undecodable = false;
  phone.released.length = 0;
  phone.picked = [video, heic, png];
});

it('attaches a HEIC photo as a JPEG and leaves videos and PNGs as picked', async () => {
  const files = await pickFiles('photos');
  expect(files.map(file => [file.name, file.mimeType, file.uri])).toEqual([
    ['IMG_4821.MOV', 'video/quicktime', 'file:///picker/IMG_4821.MOV'],
    ['IMG_4823.jpg', 'image/jpeg', 'file:///cache/converted.jpg'],
    ['shot.png', 'image/png', 'file:///picker/shot.png'],
  ]);
  expect(phone.converted).toEqual(['file:///picker/IMG_4823.HEIC']);
  // The decoded photo is freed once its JPEG is written.
  expect(phone.released.sort()).toEqual(['context', 'image']);
});

it('puts a 12 MB HEIC photo in a chat message as its JPEG, sized by the JPEG', async () => {
  phone.picked = [heic, png];
  const picked = await pickChatImages();
  expect(picked.problem).toBeUndefined();
  expect(picked.images.map(image => [image.uri, image.mimeType])).toEqual([
    ['file:///cache/converted.jpg', 'image/jpeg'],
    ['file:///picker/shot.png', 'image/png'],
  ]);
});

it('sends a photo that will not convert as picked, keeping the rest of the pick', async () => {
  phone.undecodable = true;
  const files = await pickFiles('photos');
  expect(files.map(file => [file.name, file.mimeType])).toEqual([
    ['IMG_4821.MOV', 'video/quicktime'],
    ['IMG_4823.HEIC', 'image/heic'],
    ['shot.png', 'image/png'],
  ]);
});

it('takes any document under its own name, one of a type the phone does not know as plain bytes', async () => {
  phone.documents = { canceled: false, result: [
    { uri: 'file:///docs/spec.pdf', name: 'spec.pdf', type: 'application/pdf' },
    { uri: 'file:///docs/notes.txt', name: 'notes.txt', type: 'text/plain' },
    { uri: 'file:///docs/data.json', name: 'data.json', type: 'application/json' },
    { uri: 'file:///docs/site.zip', name: 'site.zip', type: 'application/zip' },
    { uri: 'file:///docs/Makefile', name: 'Makefile', type: '' },
  ] };
  expect((await pickFiles('files')).map(file => [file.name, file.mimeType, file.isImage])).toEqual([
    ['spec.pdf', 'application/pdf', false],
    ['notes.txt', 'text/plain', false],
    ['data.json', 'application/json', false],
    ['site.zip', 'application/zip', false],
    ['Makefile', 'application/octet-stream', false],
  ]);
});

it('resolves to nothing when the person cancels', async () => {
  phone.documents = { canceled: true, result: null };
  phone.picked = [];
  expect(await pickFiles('files')).toEqual([]);
  expect(await pickFiles('photos')).toEqual([]);
});

it('takes a photo with the camera, or says how to allow it', async () => {
  phone.cameraAllowed = true;
  expect((await pickFiles('camera')).map(file => [file.name, file.mimeType])).toEqual([['1.jpg', 'image/jpeg']]);
  phone.cameraAllowed = false;
  await expect(pickFiles('camera')).rejects.toThrow('Allow camera access in Settings');
});
