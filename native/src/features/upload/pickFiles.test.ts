import { beforeEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  picked: [] as Record<string, unknown>[],
  camera: [] as Record<string, unknown>[],
  files: [] as { uri: string; name: string; type?: string }[],
  libraryCanceled: false,
  cameraCanceled: false,
  fileCanceled: false,
  cameraPermission: true,
  libraryMediaTypes: [] as string[][],
  sizes: {} as Record<string, number>,
  unreadable: new Set<string>(),
  converted: [] as string[],
  undecodable: false,
  released: [] as string[],
}));

vi.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Automatic: 'automatic', Compatible: 'compatible', Current: 'current' },
  requestCameraPermissionsAsync: () => Promise.resolve({ granted: phone.cameraPermission }),
  launchCameraAsync: () => Promise.resolve(phone.cameraCanceled ? { canceled: true, assets: [] } : { canceled: false, assets: phone.camera }),
  launchImageLibraryAsync: (options: { mediaTypes?: string[] }) => {
    phone.libraryMediaTypes.push(options.mediaTypes ?? []);
    return Promise.resolve(phone.libraryCanceled ? { canceled: true, assets: [] } : { canceled: false, assets: phone.picked });
  },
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
    constructor(readonly uri: string) {
      this.size = phone.sizes[uri] ?? this.size;
    }
    base64() {
      return phone.unreadable.has(this.uri) ? Promise.reject(new Error('ENOENT')) : Promise.resolve('AAAA');
    }
    static pickFileAsync() {
      return Promise.resolve(phone.fileCanceled ? { canceled: true } : {
        canceled: false,
        result: phone.files.map(file => ({ uri: file.uri, name: file.name, type: file.type })),
      });
    }
  },
}));

const { pickFiles } = await import('./pickFiles');
const { pickChatAttachments, pickChatImages } = await import('../chatTab/pickChatImages');

const video = { uri: 'file:///picker/IMG_4821.MOV', fileName: 'IMG_4821.MOV', mimeType: 'video/quicktime', type: 'video' };
const heic = { uri: 'file:///picker/IMG_4823.HEIC', fileName: 'IMG_4823.HEIC', mimeType: 'image/heic', type: 'image', fileSize: 12_000_000 };
const png = { uri: 'file:///picker/shot.png', fileName: 'shot.png', mimeType: 'image/png', type: 'image', fileSize: 1000 };
const bigPng = { uri: 'file:///picker/big.png', fileName: 'big.png', mimeType: 'image/png', type: 'image', fileSize: 6 * 1024 * 1024 };

beforeEach(() => {
  phone.converted.length = 0;
  phone.undecodable = false;
  phone.released.length = 0;
  phone.picked = [video, heic, png];
  phone.camera = [];
  phone.files = [];
  phone.libraryCanceled = false;
  phone.cameraCanceled = false;
  phone.fileCanceled = false;
  phone.cameraPermission = true;
  phone.libraryMediaTypes.length = 0;
  Object.keys(phone.sizes).forEach(key => delete phone.sizes[key]);
  phone.unreadable.clear();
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

it('picks any file type with Files, including PDF, text, JSON and ZIP', async () => {
  phone.files = [
    { uri: 'file:///picker/spec.pdf', name: 'spec.pdf', type: 'application/pdf' },
    { uri: 'file:///picker/notes.txt', name: 'notes.txt', type: 'text/plain' },
    { uri: 'file:///picker/data.json', name: 'data.json', type: 'application/json' },
    { uri: 'file:///picker/bundle.zip', name: 'bundle.zip', type: 'application/zip' },
  ];
  const files = await pickFiles('files');
  expect(files.map(file => [file.name, file.mimeType, file.isImage])).toEqual([
    ['spec.pdf', 'application/pdf', false],
    ['notes.txt', 'text/plain', false],
    ['data.json', 'application/json', false],
    ['bundle.zip', 'application/zip', false],
  ]);
});

it('resolves to no files when the Files picker is cancelled', async () => {
  phone.fileCanceled = true;
  await expect(pickFiles('files')).resolves.toEqual([]);
});

it('asks for camera access and reports when it is denied', async () => {
  phone.cameraPermission = false;
  phone.camera = [png];
  await expect(pickFiles('camera')).rejects.toThrow('Allow camera access in Settings to take a photo.');
  await expect(pickChatAttachments('camera', { inlineImages: true, files: true })).rejects.toThrow('Allow camera access in Settings to take a photo.');
});

it('takes a camera photo when access is granted, and resolves to no files when cancelled', async () => {
  phone.camera = [png];
  const files = await pickFiles('camera');
  expect(files.map(file => [file.name, file.mimeType])).toEqual([['shot.png', 'image/png']]);
  phone.cameraCanceled = true;
  await expect(pickFiles('camera')).resolves.toEqual([]);
  await expect(pickChatAttachments('camera', { inlineImages: true, files: true })).resolves.toEqual({ images: [], files: [] });
});

it('routes PDFs and other documents picked with Files to files, not a refusal', async () => {
  phone.files = [
    { uri: 'file:///picker/spec.pdf', name: 'spec.pdf', type: 'application/pdf' },
    { uri: 'file:///picker/notes.txt', name: 'notes.txt', type: 'text/plain' },
    { uri: 'file:///picker/data.json', name: 'data.json', type: 'application/json' },
    { uri: 'file:///picker/bundle.zip', name: 'bundle.zip', type: 'application/zip' },
  ];
  const picked = await pickChatAttachments('files', { inlineImages: true, files: true });
  expect(picked.problem).toBeUndefined();
  expect(picked.images).toEqual([]);
  expect(picked.files.map(file => [file.name, file.mimeType, file.isImage])).toEqual([
    ['spec.pdf', 'application/pdf', false],
    ['notes.txt', 'text/plain', false],
    ['data.json', 'application/json', false],
    ['bundle.zip', 'application/zip', false],
  ]);
});

it('attaches a readable image from Files inline and keeps other picked documents', async () => {
  phone.files = [
    { uri: 'file:///picker/shot.png', name: 'shot.png', type: 'image/png' },
    { uri: 'file:///picker/spec.pdf', name: 'spec.pdf', type: 'application/pdf' },
  ];
  const picked = await pickChatAttachments('files', { inlineImages: true, files: true });
  expect(picked.problem).toBeUndefined();
  expect(picked.images).toMatchObject([{ uri: 'file:///picker/shot.png', mimeType: 'image/png', data: 'AAAA' }]);
  expect(picked.files.map(file => file.name)).toEqual(['spec.pdf']);
});

it('falls back to uploading an unreadable image from Files without dropping the other files', async () => {
  phone.files = [
    { uri: 'file:///picker/broken.png', name: 'broken.png', type: 'image/png' },
    { uri: 'file:///picker/notes.txt', name: 'notes.txt', type: 'text/plain' },
  ];
  phone.unreadable.add('file:///picker/broken.png');
  const picked = await pickChatAttachments('files', { inlineImages: true, files: true });
  expect(picked.problem).toBeUndefined();
  expect(picked.images).toEqual([]);
  expect(picked.files.map(file => file.name)).toEqual(['broken.png', 'notes.txt']);
});

it('records a problem for an unreadable image when file uploads are off', async () => {
  phone.files = [{ uri: 'file:///picker/broken.png', name: 'broken.png', type: 'image/png' }];
  phone.unreadable.add('file:///picker/broken.png');
  const picked = await pickChatAttachments('files', { inlineImages: true, files: false });
  expect(picked.images).toEqual([]);
  expect(picked.files).toEqual([]);
  expect(picked.problem).toContain('broken.png was not attached');
});

it('keeps small readable photos inline and sends videos and photos over 5 MiB to files', async () => {
  phone.picked = [video, heic, png, bigPng];
  phone.sizes[bigPng.uri] = bigPng.fileSize;
  const picked = await pickChatAttachments('photos', { inlineImages: true, files: true });
  expect(picked.problem).toBeUndefined();
  expect(picked.images.map(image => [image.uri, image.mimeType])).toEqual([
    ['file:///cache/converted.jpg', 'image/jpeg'],
    ['file:///picker/shot.png', 'image/png'],
  ]);
  expect(picked.files.map(file => [file.name, file.mimeType])).toEqual([
    ['IMG_4821.MOV', 'video/quicktime'],
    ['big.png', 'image/png'],
  ]);
  expect(phone.libraryMediaTypes).toEqual([['images', 'videos']]);
});

it('sends picked photos to files when inline images are off', async () => {
  phone.picked = [png];
  const picked = await pickChatAttachments('photos', { inlineImages: false, files: true });
  expect(picked.problem).toBeUndefined();
  expect(picked.images).toEqual([]);
  expect(picked.files.map(file => [file.name, file.mimeType])).toEqual([['shot.png', 'image/png']]);
});

it('reports a photo over 5 MiB as a problem when file uploads are off', async () => {
  phone.picked = [bigPng];
  phone.sizes[bigPng.uri] = bigPng.fileSize;
  const picked = await pickChatAttachments('photos', { inlineImages: true, files: false });
  expect(picked.images).toEqual([]);
  expect(picked.files).toEqual([]);
  expect(picked.problem).toContain('big.png was not attached');
  expect(picked.problem).toContain('smaller than 5 MiB');
  expect(phone.libraryMediaTypes).toEqual([['images']]);
});

it('resolves cleanly to nothing when the photo or camera picker is cancelled', async () => {
  phone.libraryCanceled = true;
  await expect(pickChatAttachments('photos', { inlineImages: true, files: true })).resolves.toEqual({ images: [], files: [] });
  phone.libraryCanceled = false;
  phone.fileCanceled = true;
  await expect(pickChatAttachments('files', { inlineImages: true, files: true })).resolves.toEqual({ images: [], files: [] });
  phone.fileCanceled = false;
  phone.cameraCanceled = true;
  await expect(pickChatAttachments('camera', { inlineImages: true, files: true })).resolves.toEqual({ images: [], files: [] });
});
