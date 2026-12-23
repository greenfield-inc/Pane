import { expect, it } from 'vitest';
import { initialsOf } from './initials';

it("takes the first letters of a person's first and last names", () => {
  expect(initialsOf('Mara Ruiz')).toBe('MR');
  expect(initialsOf('  élodie de la Cruz (work) ')).toBe('ÉW');
  expect(initialsOf('mara')).toBe('M');
  expect(initialsOf(' 42 ')).toBe('');
  expect(initialsOf(undefined)).toBe('');
});
