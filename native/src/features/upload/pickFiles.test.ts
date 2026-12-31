import { beforeEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  picked: [] as Record<string, unknown>[],
  converted: [] as string[],
  undecodable: false,
  released: [] as string[],
  /** The Files app's pick: each address, and the type the phone gives it. */
  files: [] as [uri: string, type: string][],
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
  // It can only be read: a pick that wrote, copied or made a folder would throw here.
  File: class {
    static pickFileAsync = async () => ({ canceled: false, result: phone.files.map(([uri, type]) => new this(uri, type)) });
    size = 1000;
    md5 = 'md5';
    constructor(readonly uri: string, readonly type = '') {}
    /** As Expo has it: the last part of the decoded address. */
    get name() { return decodeURIComponent(new URL(this.uri).pathname).split('/').pop()!; }
  },
}));

const { pickFiles } = await import('./pickFiles');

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

it('sends a photo that will not convert as picked, keeping the rest of the pick', async () => {
  phone.undecodable = true;
  const files = await pickFiles('photos');
  expect(files.map(file => [file.name, file.mimeType])).toEqual([
    ['IMG_4821.MOV', 'video/quicktime'],
    ['IMG_4823.HEIC', 'image/heic'],
    ['shot.png', 'image/png'],
  ]);
});

const names = async (...files: [uri: string, type: string][]) => {
  phone.files = files;
  return (await pickFiles('files')).map(({ name }) => name);
};
const downloads = 'content://com.android.providers.downloads.documents/document/';
const storage = 'content://com.android.externalstorage.documents/document/';

it('gives an Android pick the file name at the end of its address', async () => {
  expect(await names([`${storage}primary%3ADocuments%2Freport.pdf`, 'application/pdf'], [`${storage}primary%3Anotes.txt`, 'text/plain'], [`${downloads}raw%3A%2Fstorage%2Femulated%2F0%2FDownload%2Fbuild.tar.gz`, 'application/gzip']))
    .toEqual(['report.pdf', 'notes.txt', 'build.tar.gz']);
});

it('calls an Android pick without a file name by its place and type, and invents no extension', async () => {
  expect(await names(
    [`${downloads}msf%3A1000000033`, 'application/pdf'], [`${downloads}msf%3A1000000034`, 'application/pdf'], [`${downloads}msf%3A35`, 'text/plain'], [`${downloads}msf%3A36`, 'image/jpeg'],
    ['content://com.google.android.apps.docs.storage/document/acc%3D1%3Bdoc%3Dencoded%3DaB3', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    [`${downloads}msf%3A37`, 'application/x-made-up'], [`${downloads}msf%3A38`, ''], [`${downloads}msf%3A39`, 'application/octet-stream'],
  )).toEqual(['file-1.pdf', 'file-2.pdf', 'file-3.txt', 'file-4.jpg', 'file-5.docx', 'file-6', 'file-7', 'file-8']);
});

it('uploads an Android pick from its own address, and keeps an iPhone file’s name', async () => {
  phone.files = [[`${downloads}msf%3A33`, 'application/pdf'], ['file:///picker/12:30%20notes', 'text/plain']];
  expect((await pickFiles('files')).map(({ uri, name }) => [uri, name])).toEqual([[`${downloads}msf%3A33`, 'file-1.pdf'], ['file:///picker/12:30%20notes', '12:30 notes']]);
});
