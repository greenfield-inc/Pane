import { beforeEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  picked: [] as Record<string, unknown>[],
  converted: [] as string[],
  undecodable: false,
  released: [] as string[],
  /** The Files app's pick, by address: the name Android shows, or none when it can't be read. */
  files: {} as Record<string, string | undefined>,
  /** The folders made, and the copy in each. */
  folders: new Map<string, string>(),
}));

/** Expo's files on Android: `name` is the end of the address, and only a copy into a folder gets the name Android shows. */
const { Folder, Picked } = vi.hoisted(() => {
  class Folder {
    readonly uri: string;
    constructor(...parts: string[]) { this.uri = parts.join('/'); }
    create() { phone.folders.set(this.uri, ''); }
    list() { return [new Picked(`${this.uri}/${phone.folders.get(this.uri)}`)]; }
    delete() { phone.folders.delete(this.uri); }
  }
  class Picked {
    static pickFileAsync = async () => ({ canceled: false, result: Object.keys(phone.files).map(uri => new Picked(uri)) });
    readonly uri: string;
    size = 1000;
    md5 = 'md5';
    type = 'application/pdf';
    constructor(...parts: (string | Folder)[]) { this.uri = parts.map(part => typeof part === 'string' ? part : part.uri).join('/'); }
    get name() { return decodeURIComponent(this.uri.split('/').pop()!); }
    get parentDirectory() { return new Folder(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
    async copy(folder: Folder) {
      const shown = phone.files[this.uri];
      if (!shown) throw new Error('EACCES');
      phone.folders.set(folder.uri, shown);
    }
  }
  return { Folder, Picked };
});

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
  Paths: { cache: 'file:///cache' },
  Directory: Folder,
  File: Picked,
}));

const { pickFiles } = await import('./pickFiles');

const video = { uri: 'file:///picker/IMG_4821.MOV', fileName: 'IMG_4821.MOV', mimeType: 'video/quicktime', type: 'video' };
const heic = { uri: 'file:///picker/IMG_4823.HEIC', fileName: 'IMG_4823.HEIC', mimeType: 'image/heic', type: 'image', fileSize: 12_000_000 };
const png = { uri: 'file:///picker/shot.png', fileName: 'shot.png', mimeType: 'image/png', type: 'image', fileSize: 1000 };

beforeEach(() => {
  phone.converted.length = 0;
  phone.undecodable = false;
  phone.released.length = 0;
  phone.files = {};
  phone.folders.clear();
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

const download = (id: number) => `content://com.android.providers.downloads.documents/document/msf%3A${id}`;

it('gives an Android download the name the phone shows for it, from a copy of its own', async () => {
  phone.files = { [download(33)]: 'report.pdf', [download(34)]: 'report.pdf' };
  const files = await pickFiles('files');
  expect(files.map(({ name, mimeType }) => [name, mimeType])).toEqual([['report.pdf', 'application/pdf'], ['report.pdf', 'application/pdf']]);
  // Each where the clean-up of dropped files finds it, so one's end leaves the other.
  expect(new Set(files.map(({ uri }) => uri)).size).toBe(2);
  for (const { uri } of files) expect(uri).toMatch(/^file:\/\/\/cache\/pane-received\/[^/]+\/report\.pdf$/);
});

it('takes a file that has its name already where it is', async () => {
  phone.files = { 'file:///picker/notes.txt': undefined };
  expect((await pickFiles('files')).map(({ uri, name }) => [uri, name])).toEqual([['file:///picker/notes.txt', 'notes.txt']]);
  expect(phone.folders.size).toBe(0);
});

it('attaches nothing and leaves no copy behind when a picked file can’t be read', async () => {
  phone.files = { [download(33)]: 'report.pdf', [download(34)]: undefined };
  await expect(pickFiles('files')).rejects.toThrow('Pane could not read a file you picked.');
  expect(phone.folders.size).toBe(0);
});
