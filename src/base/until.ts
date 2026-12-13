/** Waits until something is there, for at most `limit` ms. Undefined if it did not come. */
export async function until<T>(get: () => T | undefined, limit: number): Promise<T | undefined> {
  const end = Date.now() + limit;
  for (;;) {
    const found = get();
    if (found !== undefined || Date.now() > end) return found;
    await new Promise((done) => setTimeout(done, 10));
  }
}
