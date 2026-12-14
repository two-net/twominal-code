// Puts a file that is complete in the place of another. On Windows that
// fails while somebody has the other one open, which a virus scanner or the
// search does for a moment after each change. So it is tried again for a while,
// as src-tauri/src/platform/fs.rs does it.

import { rename } from "node:fs/promises";

const LIMIT = 2000;

export async function replace(next: string, path: string, move = rename, windows = process.platform === "win32"): Promise<void> {
  for (let wait = 10, waited = 0; ; waited += wait, wait *= 2) {
    try {
      return await move(next, path);
    } catch (error) {
      if (!windows || waited >= LIMIT || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}
