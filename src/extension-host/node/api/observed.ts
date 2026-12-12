// Objects that extensions set fields of, and that the window hears about.

/** An object with the same fields, which tells of each that is set. */
export function observed<T extends object>(fields: T, changed: (key: keyof T) => void): T {
  const object = {} as T;
  for (const key of Object.keys(fields) as (keyof T)[]) {
    Object.defineProperty(object, key, {
      enumerable: true,
      get: () => fields[key],
      set: (value: T[typeof key]) => {
        fields[key] = value;
        changed(key);
      },
    });
  }
  return object;
}

/** Does something once, after the code that runs now: extensions set one field after the other. */
export function soon(what: () => void): () => void {
  let waiting = false;
  return () => {
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      waiting = false;
      what();
    });
  };
}

/** Adds fields and methods without reading those that are there. */
export const extend = <A extends object, B extends object>(object: A, more: B): A & B => Object.defineProperties(object, Object.getOwnPropertyDescriptors(more)) as A & B;
