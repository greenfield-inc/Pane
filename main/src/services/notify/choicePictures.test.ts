import os from 'os';
import path from 'path';
import { expect, it } from 'vitest';
import { keepingPictures, withPicturePaths } from './choicePictures';

it('reads an option\'s picture from the folder it was asked in, and leaves an option without one alone', () => {
  const card = { choices: [{ label: 'Bar', image: 'shots/bar.png' }, { label: 'Column', image: '/w/column.png' }], questions: [{ title: 'Phone?', choices: [{ label: 'Home', image: '~/home.png' }, { label: 'None' }] }] };
  expect(withPicturePaths(card, path.resolve('/w/checkout'))).toEqual({
    choices: [{ label: 'Bar', image: path.resolve('/w/checkout', 'shots/bar.png') }, { label: 'Column', image: '/w/column.png' }],
    questions: [{ title: 'Phone?', choices: [{ label: 'Home', image: path.join(os.homedir(), 'home.png') }, { label: 'None' }] }],
  });
  expect(keepingPictures(card, () => false)).toEqual({ choices: [{ label: 'Bar' }, { label: 'Column' }], questions: [{ title: 'Phone?', choices: [{ label: 'Home' }, { label: 'None' }] }] });
});
