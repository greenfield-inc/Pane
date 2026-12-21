import { beforeEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  picked: [] as Record<string, unknown>[],
  converted: [] as string[],
  undecodable: false,
  released: [] as string[],
}));

vi.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Automatic: 'automatic', Compatible: 'compatible', Current: 'current' },
  launchImageLibraryAsync: () => Promise.resolve({ canceled: false, assets: phone.picked }),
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
  const picked = await pickChatImages({ videos: true });
  expect(picked.problem).toBeUndefined();
  expect(picked.images.map(image => [image.uri, image.mimeType])).toEqual([
    ['file:///cache/converted.jpg', 'image/jpeg'],
    ['file:///picker/shot.png', 'image/png'],
  ]);
  expect(picked.videos?.map(file => file.name)).toEqual(['IMG_4821.MOV']);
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
