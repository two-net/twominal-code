// Reads untyped JSON from an agent. Whatever does not have the shape it
// should is left out rather than trusted or refused (SRS ACP-18).

export type Json = Record<string, unknown>;

export function object(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The items of a list that `read` understands; undefined if it is no list. */
export function list<T>(value: unknown, read: (item: Json) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: T[] = [];
  for (const item of value) {
    const entry = object(item);
    const parsed = entry && read(entry);
    if (parsed !== undefined) result.push(parsed);
  }
  return result;
}

/** `value` if it is one of `known`. */
export function oneOf<T extends string>(value: unknown, known: readonly T[]): T | undefined {
  return known.includes(value as T) ? (value as T) : undefined;
}

/** The pairs of an object whose values are strings. */
export function strings(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(object(value) ?? {})) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

/** `value` without the properties that are undefined. */
export function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}
