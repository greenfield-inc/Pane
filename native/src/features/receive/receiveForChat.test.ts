import { beforeEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ bytes: {} as Record<string, string>, deleted: [] as string[] }));
vi.mock('expo-file-system', () => ({
  Directory: class {}, Paths: {},
  File: class {
    constructor(readonly uri: string) {}
    parentDirectory = { delete: () => { phone.deleted.push(this.uri); } };
    base64() { return this.uri in phone.bytes ? Promise.resolve(phone.bytes[this.uri]) : Promise.reject(new Error('ENOENT')); }
  },
}));
vi.mock('../upload/pickFiles', () => ({ toPickedFile: (uri: string, name: string, mimeType: string) => {
  if (name === 'gone.pdf') throw new Error('The file is gone.');
  return { uri, name, mimeType };
} }));

const { receiveForChat } = await import('./receiveForChat');

const received = (name: string, mimeType: string, size = 20) => ({ uri: `file:///cache/pane-received/${name}/${name}`, name, mimeType, size });
const png = received('shot.png', 'image/png');
const pdf = received('spec.pdf', 'application/pdf');
const huge = received('huge.png', 'image/png', 5 * 1024 * 1024 + 1);
const empty = received('empty.png', 'image/png', 0);
const broken = received('broken.png', 'image/png');
const ALL = { inlineImages: true, files: true };

beforeEach(() => {
  phone.bytes = { [png.uri]: 'AAAA', [huge.uri]: 'AAAA', [empty.uri]: '' };
  phone.deleted = [];
});

it('puts readable images in the message, copies everything else, and keeps only the copies that still go up', async () => {
  const { images, files, problem } = await receiveForChat({ files: [png, pdf, huge, empty, broken] }, ALL);
  expect(images).toMatchObject([{ uri: png.uri, mimeType: 'image/png', data: 'AAAA' }]);
  expect(files.map(file => file.name)).toEqual(['spec.pdf', 'huge.png', 'empty.png', 'broken.png']);
  expect(problem).toBeUndefined();
  expect(phone.deleted).toEqual([png.uri]);
});

it('says both what the phone could not copy and what the chat can not take', async () => {
  const { images, files, problem } = await receiveForChat({ files: [png, pdf], error: 'movie.mov is over 200 MB.' }, { inlineImages: true, files: false });
  expect(images).toHaveLength(1);
  expect(files).toEqual([]);
  expect(problem).toBe('movie.mov is over 200 MB. spec.pdf was not attached. Choose a PNG, JPEG, WebP or GIF image.');
  expect(phone.deleted).toEqual([png.uri, pdf.uri]);
});

it('leaves out an image with no bytes where files can not go, as a message holding it could never be sent', async () => {
  // The size says nothing, the bytes do.
  phone.bytes[png.uri] = '';
  for (const file of [empty, png]) {
    const { images, problem } = await receiveForChat({ files: [file] }, { inlineImages: true, files: false });
    expect(images).toEqual([]);
    expect(problem).toBe(`${file.name} was not attached. It is empty.`);
  }
});

it('deletes every copy when nothing could be attached', async () => {
  await expect(receiveForChat({ files: [pdf, received('gone.pdf', 'application/pdf')] }, ALL)).rejects.toThrow('The file is gone.');
  expect(phone.deleted).toHaveLength(2);
});
