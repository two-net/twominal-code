// Runs something for what has changed once that has settled, but not too
// late for what goes on changing.

export class ChangeTimers<K> {
  private readonly due = new Map<K, { timer: ReturnType<typeof setTimeout>; since: number }>();

  /** `delay`: how long after the last change. `limit`: how long after the first one at most. Both in milliseconds. */
  constructor(
    private readonly delay: number,
    private readonly limit: number,
    private readonly run: (key: K) => void,
  ) {}

  changed(key: K, delay = this.delay): void {
    const now = performance.now();
    const before = this.due.get(key);
    if (before) clearTimeout(before.timer);
    const since = before?.since ?? now;
    const timer = setTimeout(
      () => {
        this.due.delete(key);
        this.run(key);
      },
      Math.max(0, Math.min(delay, since + this.limit - now)),
    );
    this.due.set(key, { timer, since });
  }

  /** Whether there was something to run. */
  cancel(key: K): boolean {
    clearTimeout(this.due.get(key)?.timer);
    return this.due.delete(key);
  }

  /** Runs all that waits, now. */
  flush(): void {
    for (const key of [...this.due.keys()]) if (this.cancel(key)) this.run(key);
  }
}
