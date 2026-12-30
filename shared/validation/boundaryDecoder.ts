export type DecodePath = readonly (string | number)[];
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }

export class BoundaryDecodeError extends Error {
  readonly path: DecodePath;
  /** The problem without its location, such as "expected string". */
  readonly reason: string;

  constructor(message: string, path: DecodePath = []) {
    const location = path.length === 0 ? "input" : `input.${path.join(".")}`;
    super(`${location}: ${message}`);
    this.name = "BoundaryDecodeError";
    this.path = path;
    this.reason = message;
  }
}

/** One problem found by `decodeBoundaryAll`; `where` reads like `outputs[0].label` ("input" for the root). */
export interface BoundaryIssue {
  readonly path: DecodePath;
  readonly where: string;
  readonly message: string;
}

/** Every problem `decodeBoundaryAll` found, in schema field order; the message lists them as `where: message; ...`. */
export class BoundaryDecodeIssues extends BoundaryDecodeError {
  readonly issues: readonly BoundaryIssue[];

  constructor(issues: readonly BoundaryIssue[]) {
    const text = issues.map(issue => `${issue.where}: ${issue.message}`).join("; ");
    super(text, []);
    this.name = "BoundaryDecodeIssues";
    this.message = text;
    this.issues = issues;
  }
}

/** `outputs[0].label` notation for a decode path; the root is "input". */
export function formatBoundaryPath(path: DecodePath): string {
  if (path.length === 0) return "input";
  return path.reduce<string>((text, key) => {
    if (typeof key === "number") return `${text}[${key}]`;
    return text.length === 0 ? key : `${text}.${key}`;
  }, "");
}

export interface BoundaryCursor {
  readonly value: unknown;
  readonly path: DecodePath;
  /** Levels below the root; `path` does not grow while failures are silent. */
  readonly depth: number;
  child(key: string | number, value: unknown): BoundaryCursor;
  fail(message: string): never;
  /**
   * Records a child's failure when decoding with `decodeBoundaryAll` and returns true, so the
   * caller moves on to the next field; returns false otherwise, and the caller rethrows.
   */
  collect(error: BoundaryDecodeError): boolean;
  /** The same position without collecting, for schemas that must see the first failure (unions). */
  strict(): BoundaryCursor;
}

export interface BoundarySchema<T> {
  decode(cursor: BoundaryCursor): T;
}

type ObjectValue = { [key: string]: unknown };
type ObjectFields = { [key: string]: BoundarySchema<unknown> };
type InferSchema<Schema> = Schema extends BoundarySchema<infer Value> ? Value : never;
type InferObject<Fields extends ObjectFields> = {
  [Key in keyof Fields]: InferSchema<Fields[Key]>;
};

const SILENT_FAIL = Symbol("boundary.silentFail");

function cursor(value: unknown, path: DecodePath = [], issues?: BoundaryIssue[], silent = false, depth = path.length): BoundaryCursor {
  return {
    value,
    path,
    depth,
    child(key, childValue) {
      return cursor(childValue, silent ? path : [...path, key], issues, silent, depth + 1);
    },
    fail(message) {
      if (silent) throw SILENT_FAIL;
      throw new BoundaryDecodeError(message, path);
    },
    collect(error) {
      if (!issues) return false;
      issues.push(issueFrom(error));
      return true;
    },
    strict() {
      return cursor(value, path, undefined, silent, depth);
    },
  };
}

function issueFrom(error: BoundaryDecodeError): BoundaryIssue {
  return { path: error.path, where: formatBoundaryPath(error.path), message: error.reason };
}

/** Decodes one child; in collecting mode a failure is recorded (an absent value as "missing") and undefined returned. */
function decodeChild<Value>(
  current: BoundaryCursor,
  key: string | number,
  value: unknown,
  schema: BoundarySchema<Value>,
): Value | undefined {
  const child = current.child(key, value);
  try {
    return schema.decode(child);
  } catch (error) {
    if (!(error instanceof BoundaryDecodeError)) throw error;
    const reported = value === undefined ? new BoundaryDecodeError("missing", child.path) : error;
    if (!current.collect(reported)) throw error;
    return undefined;
  }
}

function primitive<T extends string | number | boolean>(
  expected: "string" | "number" | "boolean",
): BoundarySchema<T> {
  return {
    decode(current) {
      if (typeof current.value !== expected) current.fail(`expected ${expected}`);
      // SAFETY: The runtime primitive check above establishes T's primitive kind.
      return current.value as T;
    },
  };
}

/** Sets an own property, even for a key named `__proto__`, which plain assignment would take as the prototype. */
function setOwn(target: InferObject<ObjectFields>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    target[key] = value;
  }
}

function decodeUnion<Schemas extends readonly BoundarySchema<unknown>[]>(
  schemas: Schemas,
  current: BoundaryCursor,
): InferSchema<Schemas[number]> {
  const probe = cursor(current.value, current.path, undefined, true, current.depth);
  for (const schema of schemas) {
    try {
      // SAFETY: Schemas[number] is the schema being decoded in this iteration.
      return schema.decode(probe) as InferSchema<Schemas[number]>;
    } catch (error) {
      if (error !== SILENT_FAIL && !(error instanceof BoundaryDecodeError)) throw error;
    }
  }
  return current.fail("did not match any allowed shape");
}

/** Past this nesting a JSON value fails to decode, rather than overflowing the stack. */
const MAX_JSON_DEPTH = 512;

/** Copies a JSON value without tracking where it is; undefined when any part of it does not decode. */
function copyJsonValue(value: unknown, depth: number): JsonValue | undefined {
  if (depth > MAX_JSON_DEPTH) return undefined;
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const item = copyJsonValue(value[index], depth + 1);
      if (item === undefined) return undefined;
      items.push(item);
    }
    return items;
  }
  // SAFETY: The null and array branches above leave only indexable JSON objects.
  const source = value as ObjectValue;
  const copy: JsonObject = {};
  for (const key of Object.keys(source)) {
    const property = source[key];
    // Match JSON.stringify: an undefined property is an absent key, not an invalid value.
    if (property === undefined) continue;
    const item = copyJsonValue(property, depth + 1);
    if (item === undefined) return undefined;
    setOwn(copy, key, item);
  }
  return copy;
}

function decodeJsonValue(current: BoundaryCursor): JsonValue {
  const copy = copyJsonValue(current.value, current.depth);
  return copy === undefined ? decodeJsonValueWithPath(current) : copy;
}

/** The same decode one cursor at a time: slower, but its failure names the path. */
function decodeJsonValueWithPath(current: BoundaryCursor): JsonValue {
  if (current.depth > MAX_JSON_DEPTH) return current.fail(`JSON nesting is deeper than ${MAX_JSON_DEPTH} levels`);
  if (
    current.value === null ||
    typeof current.value === "string" ||
    typeof current.value === "number" ||
    typeof current.value === "boolean"
  ) {
    return current.value;
  }
  if (Array.isArray(current.value)) {
    return current.value.map((value, index) => decodeJsonValueWithPath(current.child(index, value)));
  }
  if (typeof current.value === "object") {
    // SAFETY: The null and array branches above leave only indexable JSON objects.
    const source = current.value as ObjectValue;
    const decoded: JsonObject = {};
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined) setOwn(decoded, key, decodeJsonValueWithPath(current.child(key, value)));
    }
    return decoded;
  }
  return current.fail("expected JSON value");
}

function decodeJsonObject(current: BoundaryCursor): JsonObject {
  const value = decodeJsonValue(current);
  if (value !== null && !Array.isArray(value) && typeof value === "object") return value;
  return current.fail("expected JSON object");
}

export const boundary = {
  string: primitive<string>("string"),
  nonEmptyString: {
    decode(current: BoundaryCursor): string {
      const value = primitive<string>("string").decode(current);
      return value.trim().length > 0 ? value : current.fail("expected non-empty string");
    },
  } satisfies BoundarySchema<string>,
  number: primitive<number>("number"),
  boolean: primitive<boolean>("boolean"),
  json: { decode: decodeJsonValue } satisfies BoundarySchema<JsonValue>,
  jsonObject: { decode: decodeJsonObject } satisfies BoundarySchema<JsonObject>,
  literal<const Value extends string | number | boolean | null>(
    expected: Value,
  ): BoundarySchema<Value> {
    return {
      decode(current) {
        if (current.value !== expected) current.fail(`expected literal ${String(expected)}`);
        return expected;
      },
    };
  },
  enumeration<const Values extends readonly (string | number)[]>(
    ...values: Values
  ): BoundarySchema<Values[number]> {
    return {
      decode(current) {
        for (const value of values) {
          if (current.value === value) return value;
        }
        return current.fail(`expected one of ${values.join(", ")}`);
      },
    };
  },
  optional<Value>(schema: BoundarySchema<Value>): BoundarySchema<Value | undefined> {
    return {
      decode(current) {
        return current.value === undefined ? undefined : schema.decode(current);
      },
    };
  },
  nullable<Value>(schema: BoundarySchema<Value>): BoundarySchema<Value | null> {
    return {
      decode(current) {
        return current.value === null ? null : schema.decode(current);
      },
    };
  },
  array<Value>(schema: BoundarySchema<Value>): BoundarySchema<Value[]> {
    return {
      decode(current) {
        const values = current.value;
        if (Array.isArray(values)) {
          // SAFETY: decodeChild returns undefined only after recording an issue, and decodeBoundaryAll then throws.
          return values.map((value, index) => decodeChild(current, index, value, schema) as Value);
        }
        return current.fail("expected array");
      },
    };
  },
  object<const Fields extends ObjectFields>(fields: Fields): BoundarySchema<InferObject<Fields>> {
    const entries = Object.entries(fields);
    return {
      decode(current) {
        if (typeof current.value !== "object" || current.value === null || Array.isArray(current.value)) {
          current.fail("expected object");
        }
        // SAFETY: The object/null/array checks above establish an indexable plain object.
        const source = current.value as ObjectValue;
        // SAFETY: The loop below fills in every field with its own schema's value; an undefined one stays absent.
        const decoded = {} as InferObject<Fields>;
        for (const [key, schema] of entries) {
          if (schema === undefined) current.fail(`missing schema for ${key}`);
          const value = decodeChild(current, key, Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined, schema);
          if (value !== undefined) setOwn(decoded, key, value);
        }
        return decoded;
      },
    };
  },
  /** An object with any string keys, each value decoded by `schema`. */
  record<Value>(schema: BoundarySchema<Value>): BoundarySchema<Record<string, Value>> {
    return {
      decode(current) {
        if (typeof current.value !== "object" || current.value === null || Array.isArray(current.value)) {
          current.fail("expected object");
        }
        // SAFETY: The object/null/array checks above establish an indexable plain object.
        const source = current.value as ObjectValue;
        const decoded: Record<string, Value> = {};
        for (const key of Object.keys(source)) {
          // SAFETY: decodeChild returns undefined only after recording an issue, and decodeBoundaryAll then throws.
          decoded[key] = decodeChild(current, key, source[key], schema) as Value;
        }
        return decoded;
      },
    };
  },
  /** Accepts a decoded value only when `test` holds; otherwise fails with `message`. */
  refine<Value>(
    schema: BoundarySchema<Value>,
    test: (value: Value) => boolean,
    message: string,
  ): BoundarySchema<Value> {
    return {
      decode(current) {
        const value = schema.decode(current);
        return test(value) ? value : current.fail(message);
      },
    };
  },
  union<const Schemas extends readonly BoundarySchema<unknown>[]>(
    ...schemas: Schemas
  ): BoundarySchema<InferSchema<Schemas[number]>> {
    return {
      decode(current) {
        return decodeUnion(schemas, current);
      },
    };
  },
};

export function decodeBoundary<Value>(
  value: unknown,
  schema: BoundarySchema<Value>,
): Value {
  return schema.decode(cursor(value));
}

/**
 * Like `decodeBoundary`, but reports every problem at once: object fields and array items are all
 * decoded, an absent required field reads "missing", and a failure throws `BoundaryDecodeIssues`.
 * Opt-in, for payloads people and agents write by hand.
 */
export function decodeBoundaryAll<Value>(
  value: unknown,
  schema: BoundarySchema<Value>,
): Value {
  const issues: BoundaryIssue[] = [];
  let decoded: Value;
  try {
    decoded = schema.decode(cursor(value, [], issues));
  } catch (error) {
    if (!(error instanceof BoundaryDecodeError)) throw error;
    issues.push(issueFrom(error));
    throw new BoundaryDecodeIssues(issues);
  }
  if (issues.length > 0) throw new BoundaryDecodeIssues(issues);
  return decoded;
}

export function decodeOptionalBoundary<Value>(
  value: unknown,
  schema: BoundarySchema<Value>,
): Value | undefined {
  try {
    return schema.decode(cursor(value, [], undefined, true));
  } catch (error) {
    if (error === SILENT_FAIL || error instanceof BoundaryDecodeError) return undefined;
    throw error;
  }
}
