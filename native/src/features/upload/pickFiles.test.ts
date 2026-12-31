import { beforeEach, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  picked: [] as Record<string, unknown>[],
  /** What the document picker answers. */
  documents: { canceled: true, result: null } as { canceled: boolean; result: { uri: string; name: string; type: string | null }[] | null },
  /** What another app calls its `content://` files, by address; one without a name here can't be copied. */
  named: {} as Record<string, string>,
  /** The files copied, and the folders in the phone's cache with what each holds. */
  copied: [] as string[], folders: new Map<string, string[]>(),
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
vi.mock('expo-file-system', () => {
  class Directory {
    readonly uri: string;
    constructor(...parts: string[]) { this.uri = parts.join('/'); }
    create() { phone.folders.set(this.uri, []); }
    delete() { phone.folders.delete(this.uri); }
    list() { return (phone.folders.get(this.uri) ?? []).map(name => new File(`${this.uri}/${name}`)); }
  }
  class File {
    static pickFileAsync = () => Promise.resolve({ ...phone.documents, result: phone.documents.result?.map(({ uri, name, type }) => Object.assign(new File(uri), { name, type })) });
    size = 1000;
    md5 = 'md5';
    name: string;
    type: string | null = null;
    constructor(readonly uri: string) { this.name = decodeURIComponent(uri.split('/').pop() ?? ''); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
    base64() { return Promise.resolve('AAAA'); }
    // As Expo's on Android: into a folder, under the name the other app gives the file.
    async copy(to: Directory) {
      phone.copied.push(this.uri);
      if (!(this.uri in phone.named)) throw new Error('Unable to open input stream');
      phone.folders.get(to.uri)?.push(phone.named[this.uri]);
    }
  }
  return { Directory, File, Paths: { cache: 'file:///cache' } };
});

const { pickFiles } = await import('./pickFiles');
const { discardReceived } = await import('../receive/discard');
const { pickChatImages } = await import('../chatTab/pickChatImages');

const video = { uri: 'file:///picker/IMG_4821.MOV', fileName: 'IMG_4821.MOV', mimeType: 'video/quicktime', type: 'video' };
const heic = { uri: 'file:///picker/IMG_4823.HEIC', fileName: 'IMG_4823.HEIC', mimeType: 'image/heic', type: 'image', fileSize: 12_000_000 };
const png = { uri: 'file:///picker/shot.png', fileName: 'shot.png', mimeType: 'image/png', type: 'image', fileSize: 1000 };

beforeEach(() => {
  phone.converted.length = 0;
  phone.undecodable = false;
  phone.released.length = 0;
  phone.copied.length = 0;
  phone.folders.clear();
  phone.named = {};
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

it('takes a file iOS knows no type for, with the rest of the pick', async () => {
  phone.documents = { canceled: false, result: [
    { uri: 'file:///docs/Makefile', name: 'Makefile', type: null },
    { uri: 'file:///docs/report.pdf', name: 'report.pdf', type: 'application/pdf' },
    { uri: 'file:///docs/shot.png', name: 'shot.png', type: 'image/png' },
  ] };
  expect((await pickFiles('files')).map(file => [file.name, file.mimeType, file.isImage])).toEqual([
    ['Makefile', 'application/octet-stream', false],
    ['report.pdf', 'application/pdf', false],
    ['shot.png', 'image/png', true],
  ]);
  // iOS hands over a copy of its own already.
  expect(phone.copied).toEqual([]);
});

describe('a file from another app on Android, whose address is not its name', () => {
  const download = 'content://com.android.providers.downloads.documents/document/msf%3A1000001234';
  const pick = async (type: string | null, name = 'msf:1000001234') => {
    phone.documents = { canceled: false, result: [{ uri: download, name, type }] };
    return pickFiles('files');
  };

  it('has the name that app shows, from a copy the upload\'s cleanup deletes', async () => {
    phone.named = { [download]: 'report.pdf' };
    const [file] = await pick('application/pdf');
    expect(file).toMatchObject({ name: 'report.pdf', mimeType: 'application/pdf' });
    expect(file.uri).toMatch(/^file:\/\/\/cache\/pane-received\/[^/]+\/report\.pdf$/);
    discardReceived(file.uri);
    expect(phone.folders.size).toBe(0);
  });

  it('goes from where it is when it can\'t be copied, with an extension from its type, and leaves no folder behind', async () => {
    const names = async (type: string | null, name?: string) => (await pick(type, name)).map(file => [file.name, file.uri]);
    expect(await names('application/pdf')).toEqual([['msf:1000001234.pdf', download]]);
    expect(await names('text/plain')).toEqual([['msf:1000001234.txt', download]]);
    expect(await names(null)).toEqual([['msf:1000001234', download]]);
    expect(await names('application/pdf', 'spec.pdf')).toEqual([['spec.pdf', download]]);
    expect(phone.folders.size).toBe(0);
  });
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
