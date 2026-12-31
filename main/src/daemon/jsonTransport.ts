import {
  decodeBoundary,
  type BoundarySchema,
} from '../../../shared/validation/boundaryDecoder';

/** `JSON.stringify` for a value that must have a JSON form; throws when it has none. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- JSON transport serializes an external value.
export function stringifyJsonTransport(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error('JSON transport value is not serializable');
  }
  return serialized;
}

export function serializeJsonTransport<Decoded>(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- JSON transport serializes an external value, then validates the result with the supplied schema.
  value: unknown,
  schema: BoundarySchema<Decoded>,
): Decoded {
  return decodeBoundary(JSON.parse(stringifyJsonTransport(value)), schema);
}
