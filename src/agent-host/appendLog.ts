// A file of lines that is only added to, among the workspace's transcripts.

import { transcriptAppend } from "../platform/ipc";

/**
 * Writes lines in order. Those that cannot be written are kept and go first
 * the next time, so that nothing an agent did is missing later (SRS SEC-6).
 */
export class AppendLog {
  private unwritten: string[] = [];
  private failing = false;
  private last: Promise<void> = Promise.resolve();

  /** `onFail` is told once, and again only after writing has worked. */
  constructor(
    private readonly id: string,
    private readonly onFail: (error: unknown) => void,
  ) {}

  /** Without lines, it only tries again what could not be written. Does not reject. */
  append(lines?: string): Promise<void> {
    if (lines) this.unwritten.push(lines);
    return (this.last = this.last.then(() => this.write()));
  }

  /** Forgets what is not written. */
  clear(): void {
    this.unwritten = [];
  }

  private async write(): Promise<void> {
    const lines = this.unwritten;
    if (!lines.length) return;
    this.unwritten = [];
    try {
      await transcriptAppend(this.id, lines.join("\n"));
      this.failing = false;
    } catch (error) {
      this.unwritten = [...lines, ...this.unwritten];
      if (this.failing) return;
      this.failing = true;
      this.onFail(error);
    }
  }
}
