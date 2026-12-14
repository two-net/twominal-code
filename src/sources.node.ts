// The source of the app, for the tests that read it: what it may connect to
// (privacy.node.test.ts), and how it is put together (architecture.node.test.ts).

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..");

export interface Source {
  name: string;
  text: string;
}

export const textOf = (name: string): string => readFileSync(join(ROOT, name), "utf8");

export const filesIn = (folder: string, kind: RegExp): Source[] =>
  readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => kind.test(name))
    .map((name) => ({ name, text: textOf(`${folder}/${name}`) }));

/** What runs in the window and in the extension host, by its path in src. */
export const program = filesIn("src", /\.(tsx?|mjs|js|html)$/).filter(({ name }) => !/\.test\.tsx?$|\.node\.ts$|^agent-host\/testing\//.test(name));

/** The Rust side by its path in src-tauri/src, without its tests, which are at the end of each file. */
export const native = filesIn("src-tauri/src", /\.rs$/).map(({ name, text }) => ({ name, text: text.split(/^#\[cfg\(test\)\]\n(?:pub )?mod /m)[0] }));

/** The names of the files in which `what` is found, in order. */
export const using = (files: readonly Source[], what: RegExp): string[] =>
  files
    .filter(({ text }) => what.test(text))
    .map(({ name }) => name)
    .sort();
