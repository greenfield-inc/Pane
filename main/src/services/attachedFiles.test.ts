import { describe, expect, it } from 'vitest';
import { splitAttached } from '../../../shared/attachedFiles';

const kept = (name: string) => `/home/mara/.pane/files/pane-1_1766850000000_ab12cd/${name}`;

describe('splitAttached', () => {
  it('takes the attached files off a comment and leaves its words', () => {
    expect(splitAttached(`Like these.\n\nBoth.\n${kept('Header, wide.png')}\n${kept('brief.pdf')}`)).toEqual({ words: 'Like these.\n\nBoth.', files: [
      { path: kept('Header, wide.png'), name: 'Header, wide.png', image: true }, { path: kept('brief.pdf'), name: 'brief.pdf', image: false },
    ] });
    expect(splitAttached(kept('a.png')).words).toBe('');
  });

  it('gives a file Pane renamed a plain name, on every system', () => {
    expect(splitAttached('/home/mara/.pane/images/pane-1_2_1766850000000_ab12cd.jpeg').files[0]).toMatchObject({ name: 'Image.jpeg', image: true });
    expect(splitAttached('C:\\Users\\mara\\.pane\\files\\pane-1_1766850000000_ab12cd.pdf').files[0]).toMatchObject({ name: 'File.pdf', image: false });
    expect(splitAttached('C:\\Users\\mara\\.pane\\files\\pane-1_1766850000000_ab12cd\\a.png').files[0]).toMatchObject({ name: 'a.png', image: true });
  });

  it('takes them out from between comments read as one text', () => {
    expect(splitAttached(`One\n${kept('a.png')}\nTwo\n${kept('b.png')}`)).toMatchObject({ words: 'One\nTwo', files: [{ name: 'a.png' }, { name: 'b.png' }] });
  });

  it.each([`Look at ${kept('a.png')} again`, '/home/mara/projects/files/header.png', 'files/pane-1_1766850000000_ab12cd/a.png', 'No files here.\n'])('leaves what the person typed as text: %s', text => {
    expect(splitAttached(text)).toEqual({ words: text, files: [] });
  });
});
