// What an extension keeps: `globalState` and `workspaceState` (SRS EXT-6).
// Each is a JSON file. Several windows can have the same one open, so writing
// puts in only what this window changed.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type * as vscode from "vscode";
import { replace } from "./replace";

const SAVE_DELAY = 50;
type Values = Record<string, unknown>;

async function readValues(path: string): Promise<Values> {
  try {
    const read: unknown = JSON.parse(await readFile(path, "utf8"));
    return typeof read === "object" && read !== null && !Array.isArray(read) ? (read as Values) : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    // A damaged file must not keep the extension from starting.
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

export class Memento implements vscode.Memento {
  private changed = new Map<string, unknown>();
  private saving: Promise<void> | undefined;

  private constructor(
    private readonly path: string | undefined,
    private values: Values,
  ) {}

  /** Without a path, as without a workspace, it lasts as long as the host. */
  static async open(path: string | undefined): Promise<Memento> {
    return new Memento(path, path ? await readValues(path) : {});
  }

  keys(): readonly string[] {
    return Object.keys(this.values);
  }

  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  get<T>(key: string, defaultValue?: T): T | undefined {
    const value = Object.hasOwn(this.values, key) ? this.values[key] : undefined;
    return (value === undefined ? defaultValue : value) as T | undefined;
  }

  update(key: string, value: unknown): Promise<void> {
    // As it will be read back: without functions, and no longer the caller's object.
    const kept: unknown = value === undefined ? undefined : JSON.parse(JSON.stringify(value) ?? "null");
    if (kept === undefined) delete this.values[key];
    else this.values[key] = kept;
    if (!this.path) return Promise.resolve();
    this.changed.set(key, kept);
    // Changes that come together are written together.
    this.saving ??= new Promise<void>((done) => setTimeout(done, SAVE_DELAY)).then(() => this.save());
    return this.saving;
  }

  /** Only settings sync would use it, which this app does not have. */
  setKeysForSync(): void {}

  private async save(): Promise<void> {
    this.saving = undefined;
    const changed = this.changed;
    this.changed = new Map();
    const path = this.path!;
    const values = await readValues(path);
    for (const [key, value] of changed) {
      if (value === undefined) delete values[key];
      else values[key] = value;
    }
    await mkdir(dirname(path), { recursive: true });
    const next = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(next, JSON.stringify(values, undefined, 2));
      await replace(next, path);
    } catch (error) {
      await rm(next, { force: true });
      throw error;
    }
  }

  /** Done when everything is written. */
  async flush(): Promise<void> {
    await this.saving;
  }
}
