// The backups on the disk (SRS REL-1), each under the key of its document.
// What is done to one is done in order, so that a backup that nobody needs
// any more does not come back, and one that is needed does not go.

import { backupDelete, backupWrite, errorMessage } from "../platform/ipc";

export class BackupFiles {
  private readonly kept = new Set<string>();
  private readonly work = new Map<string, Promise<void>>();
  /** Those that could not be written the last time. */
  private readonly failed = new Set<string>();
  log: (message: string) => void = console.error;
  /** Called when one fails, and then not before one works again. */
  onFailing: (reason: string) => void = () => undefined;

  /** Whether something that should be safe is not. */
  get failing(): boolean {
    return this.failed.size > 0;
  }

  /** There is one from an earlier run. */
  found(key: string): void {
    this.kept.add(key);
  }

  /** Keeps what `make` gives when its turn comes, if that is something. Says whether it is on the disk now. */
  async write(key: string, make: () => Promise<Uint8Array | undefined>): Promise<"written" | "unwanted" | "failed"> {
    let result: "written" | "unwanted" | "failed" = "unwanted";
    await this.next(key, async () => {
      try {
        const bytes = await make();
        if (!bytes) return;
        await backupWrite(bytes);
        this.kept.add(key);
        this.failed.delete(key);
        result = "written";
      } catch (error) {
        result = "failed";
        this.log(`Cannot back up ${key}: ${errorMessage(error)}`);
        const first = !this.failing;
        this.failed.add(key);
        if (first) this.onFailing(errorMessage(error));
      }
    });
    return result;
  }

  /** Also one that is being written. */
  async remove(key: string): Promise<void> {
    this.failed.delete(key);
    if (!this.kept.has(key) && !this.isBusy(key)) return;
    await this.next(key, async () => {
      this.failed.delete(key);
      if (!this.kept.has(key)) return;
      try {
        await backupDelete(key);
        this.kept.delete(key);
      } catch (error) {
        this.log(`Cannot delete the backup of ${key}: ${errorMessage(error)}`);
      }
    });
  }

  /** Something of this key is being written or deleted, or waits for its turn. */
  isBusy(key: string): boolean {
    return this.work.has(key);
  }
  /** What was begun for this key is done. */
  done(key: string): Promise<void> {
    return this.work.get(key) ?? Promise.resolve();
  }
  async allDone(): Promise<void> {
    await Promise.all(this.work.values());
  }

  /** `work` does not fail. */
  private next(key: string, work: () => Promise<void>): Promise<void> {
    const done = this.done(key)
      .then(work)
      .then(() => {
        if (this.work.get(key) === done) this.work.delete(key);
      });
    this.work.set(key, done);
    return done;
  }
}
