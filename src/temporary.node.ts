// Folders for tests that need real files.

import { realpathSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spelled } from "./base/paths";

/** Where a path leads, spelled as the app has it. Windows gives short names ("RUNNER~1") for some folders. */
export const real = (path: string): string => spelled(realpathSync.native(path));

/** A new folder, such as "/private/tmp/twominal-debug-x1y2z3". */
export const temporaryFolder = async (name: string): Promise<string> => real(await mkdtemp(join(tmpdir(), `twominal-${name}-`)));

// On Windows a folder stays as long as a program works in it, also for a moment after its end.
const PATIENCE = { recursive: true, force: true, maxRetries: 20, retryDelay: 100 };

export const removeFolder = (path: string): Promise<void> => rm(path, PATIENCE);
export const removeFolderNow = (path: string): void => rmSync(path, PATIENCE);
