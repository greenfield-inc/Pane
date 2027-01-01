import { describe, expect, it } from 'vitest';
import {
  boundary,
  BoundaryDecodeError,
  BoundaryDecodeIssues,
  decodeBoundary,
  decodeBoundaryAll,
  decodeOptionalBoundary,
} from '../../../shared/validation/boundaryDecoder';

const itemSchema = boundary.object({
  label: boundary.nonEmptyString,
  url: boundary.refine(boundary.nonEmptyString, value => value.startsWith('https://'), 'expected an https URL'),
  note: boundary.optional(boundary.string),
});
const payloadSchema = boundary.object({
  name: boundary.optional(boundary.string),
  items: boundary.optional(boundary.array(itemSchema)),
  tags: boundary.optional(boundary.array(boundary.string)),
  choice: boundary.optional(boundary.union(boundary.literal('a'), itemSchema)),
});

function issuesOf(run: () => void): BoundaryDecodeIssues {
  try {
    run();
  } catch (error) {
    if (error instanceof BoundaryDecodeIssues) return error;
    throw error;
  }
  throw new Error('expected decoding to fail');
}

describe('decodeBoundaryAll', () => {
  it('collects missing own fields rather than accepting inherited values', () => {
    const inherited = Object.setPrototypeOf({}, { label: 'inherited', url: 'https://example.test' });

    const error = issuesOf(() => decodeBoundaryAll({ items: [inherited] }, payloadSchema));

    expect(error.issues.map(issue => `${issue.where}: ${issue.message}`)).toEqual([
      'items[0].label: missing',
      'items[0].url: missing',
    ]);
    expect(() => decodeBoundary(inherited, itemSchema)).toThrow('input.label: expected string');
  });

  it('reports every field problem at once, with "missing" for absent required fields', () => {
    const error = issuesOf(() => decodeBoundaryAll({
      name: 3,
      items: [{}, { label: 'ok', url: 'ftp://x' }],
      tags: ['fine', 1],
    }, payloadSchema));

    expect(error.issues.map(issue => `${issue.where}: ${issue.message}`)).toEqual([
      'name: expected string',
      'items[0].label: missing',
      'items[0].url: missing',
      'items[1].url: expected an https URL',
      'tags[1]: expected string',
    ]);
    expect(error.message).toBe(
      'name: expected string; items[0].label: missing; items[0].url: missing; '
      + 'items[1].url: expected an https URL; tags[1]: expected string',
    );
    expect(error).toBeInstanceOf(BoundaryDecodeError);
  });

  it('returns the same value as decodeBoundary for valid input', () => {
    const value = { name: 'n', items: [{ label: 'l', url: 'https://x', note: 'n' }], tags: ['t'], choice: 'a' };
    expect(decodeBoundaryAll(value, payloadSchema)).toEqual(decodeBoundary(value, payloadSchema));
  });

  it('reports a union that matches no shape once, at the union path', () => {
    const error = issuesOf(() => decodeBoundaryAll({ choice: { label: 'x' } }, payloadSchema));
    expect(error.issues.map(issue => `${issue.where}: ${issue.message}`)).toEqual(['choice: did not match any allowed shape']);
  });

  it('reports a non-object root as one issue at "input"', () => {
    const error = issuesOf(() => decodeBoundaryAll([], payloadSchema));
    expect(error.issues.map(issue => `${issue.where}: ${issue.message}`)).toEqual(['input: expected object']);
  });

  it('leaves decodeBoundary stopping at the first error with its existing text', () => {
    expect(() => decodeBoundary({ items: [{}] }, payloadSchema)).toThrow('input.items.0.label: expected string');
  });

  it('F-2: keeps JSON keys named __proto__ as own data, at the top level and nested', () => {
    const text = '{"__proto__":{"state":"changed","__proto__":{"deep":true}},"ok":true}';
    const decoded = decodeBoundary(JSON.parse(text), boundary.jsonObject);
    expect(Object.hasOwn(decoded, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    expect(JSON.stringify(decoded)).toBe(text);
    expect(JSON.stringify(decodeBoundary(JSON.parse(`[${text}]`), boundary.json))).toBe(`[${text}]`);
  });

  it('keeps a declared __proto__ field as own data, and does not read an inherited one', () => {
    const schema = boundary.object({ ['__proto__']: boundary.optional(boundary.json) });
    const decoded = decodeBoundary(JSON.parse('{"__proto__":{"__proto__":{"deep":true}}}'), schema);
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    expect(JSON.stringify(decoded)).toBe('{"__proto__":{"__proto__":{"deep":true}}}');
    expect(Object.hasOwn(decodeBoundary({}, schema), '__proto__')).toBe(false);
  });

  it('F-1: rejects JSON nested past the depth limit with a decode error, not a stack overflow', () => {
    const deep = JSON.parse(`{"x":${'['.repeat(20_000)}0${']'.repeat(20_000)}}`);
    expect(() => decodeBoundary(deep, boundary.jsonObject)).toThrow(BoundaryDecodeError);
    const fine = JSON.parse(`{"x":${'['.repeat(100)}0${']'.repeat(100)}}`);
    expect(JSON.stringify(decodeBoundary(fine, boundary.jsonObject))).toBe(JSON.stringify(fine));
  });

  it('accepts 512 levels of JSON and names the path of the 513th, also inside a union', () => {
    const nested = (levels: number) => JSON.parse(`${'['.repeat(levels)}0${']'.repeat(levels)}`);
    expect(JSON.stringify(decodeBoundary(nested(512), boundary.json))).toBe('['.repeat(512) + '0' + ']'.repeat(512));
    expect(() => decodeBoundary(nested(513), boundary.json))
      .toThrow(`input.${Array(513).fill('0').join('.')}: JSON nesting is deeper than 512 levels`);

    const either = boundary.union(boundary.object({ data: boundary.json }), boundary.object({ other: boundary.string }));
    expect(() => decodeBoundary({ data: nested(511) }, either)).not.toThrow();
    expect(() => decodeBoundary({ data: nested(512) }, either)).toThrow('input: did not match any allowed shape');
    expect(() => decodeBoundary({ data: nested(20_000) }, either)).toThrow(BoundaryDecodeError);

    expect(decodeOptionalBoundary(nested(512), boundary.json)).toStrictEqual(nested(512));
    expect(decodeOptionalBoundary(nested(513), boundary.json)).toBeUndefined();
    expect(decodeOptionalBoundary({ data: nested(511) }, either)).toStrictEqual({ data: nested(511) });
    expect(decodeOptionalBoundary({ data: nested(512) }, either)).toBeUndefined();
  });

  it('rejects values JSON cannot hold, naming where they are', () => {
    for (const value of [undefined, () => 1, Symbol('x'), 1n]) {
      expect(() => decodeBoundary(value, boundary.json)).toThrow('input: expected JSON value');
      expect(() => decodeBoundary({ rows: [1, value] }, boundary.json)).toThrow('input.rows.1: expected JSON value');
      expect(decodeOptionalBoundary([value], boundary.json)).toBeUndefined();
    }
    const cyclic: object[] = [];
    cyclic.push(cyclic);
    expect(() => decodeBoundary(cyclic, boundary.json)).toThrow('JSON nesting is deeper than 512 levels');
  });

  it('copies JSON without touching the input, leaving out undefined properties', () => {
    const input = { rows: [{ id: 1, gone: undefined }], none: null };
    const decoded = decodeBoundary(input, boundary.json);
    expect(decoded).toStrictEqual({ rows: [{ id: 1 }], none: null });
    decodeBoundary(decoded, boundary.object({ rows: boundary.array(boundary.json) })).rows.push('added');
    expect(decoded).toStrictEqual({ rows: [{ id: 1 }], none: null });
    expect(Object.keys(input.rows[0])).toEqual(['id', 'gone']);
  });
});
