// What the performance run works with: a project, a thread with a long
// transcript, and extensions. All of it is made up, and the same each time.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { crc32 } from "node:zlib";
import { fileURLToPath } from "node:url";
import { fetchVsix, key } from "../compat/download.mjs";
import { spelled } from "./app.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");

/** A source file of this many lines, as somebody might have written it. */
export function source(lines) {
  const out = ['import { readFile } from "./files";', ""];
  for (let n = 0; out.length < lines - 1; n++) {
    out.push(
      `/** What item ${n} needs to be listed, and how often it was asked for. */`,
      `export interface Item${n} {`,
      "  readonly name: string;",
      "  count: number;",
      `  kind?: "file" | "folder" | "link${n}";`,
      "}",
      "",
      `export async function collect${n}(items: readonly Item${n}[], limit = ${n + 10}): Promise<string[]> {`,
      "  const found: string[] = [];",
      "  for (const item of items) {",
      `    if (item.count > limit || item.name === "item-${n}") continue;`,
      `    const text = await readFile(\`\${item.name}/\${item.kind ?? "file"}.txt\`);`,
      "    // An empty one says nothing, so it is left out.",
      "    if (text.trim().length !== 0) found.push(text.replace(/\\s+/g, \" \"));",
      "  }",
      "",
      "  return found.sort((a, b) => a.localeCompare(b));",
      "}",
      "",
    );
  }
  return [...out.slice(0, lines - 1), ""].join("\n");
}

/** A log of `bytes` bytes. */
function log(bytes) {
  const out = [];
  let size = 0;
  for (let n = 0; size < bytes; n++) {
    const line = `2026-12-13T10:${String(n % 60).padStart(2, "0")}:00.${String(n % 1000).padStart(3, "0")}Z ${["INFO", "WARN", "DEBUG"][n % 3]} worker-${n % 8} request ${n} took ${(n * 7) % 900} ms for /api/items/${n % 5000}\n`;
    out.push(line);
    size += line.length;
  }
  return out.join("").slice(0, bytes - 1) + "\n";
}

/** Makes the project if it is not there, or puts it back as it was. Gives its folder. */
export function makeProject(cache) {
  const folder = join(cache, "project");
  const git = (...args) => execFileSync("git", ["-C", folder, "-c", "user.name=Perf", "-c", "user.email=perf@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { stdio: ["ignore", "pipe", "inherit"] });
  if (!existsSync(join(folder, ".git/made"))) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(join(folder, "src"), { recursive: true });
    mkdirSync(join(folder, "many"));
    writeFileSync(join(folder, "tsconfig.json"), '{ "compilerOptions": { "strict": true, "target": "es2022", "module": "esnext", "moduleResolution": "bundler", "noEmit": true }, "include": ["src"] }\n');
    writeFileSync(join(folder, ".gitignore"), "/perf.json\n");
    writeFileSync(join(folder, "src/files.ts"), "export const readFile = async (path: string): Promise<string> => path;\n");
    writeFileSync(join(folder, "src/big.ts"), source(10_000));
    writeFileSync(join(folder, "src/changed.ts"), source(10_000));
    for (let n = 1; n <= 3000; n++) writeFileSync(join(folder, `many/file-${n}.ts`), `export const value${n} = ${n};\n`);
    writeFileSync(join(folder, "large.log"), log(50_000_000));
    git("init", "-q", "-b", "main");
    git("config", "core.autocrlf", "false");
    git("add", "-A");
    git("commit", "-q", "-m", "The project");
    writeFileSync(join(folder, ".git/made"), "");
  }
  git("checkout", "-q", "--", ".");
  git("clean", "-fdqx");
  // Work that is not committed: some lines here and there in one file, and every third line in the other.
  const change = (file, every) => writeFileSync(join(folder, file), source(10_000).split("\n").map((line, n) => (n % every === every - 1 ? `${line} // ${n}` : line)).join("\n"));
  change("src/big.ts", 250);
  change("src/changed.ts", 3);
  return spelled(realpathSync(folder));
}

/** The log of a thread with `count` entries (src/agent-host/transcript.ts). */
export function transcript(count) {
  const records = [];
  let time = Date.UTC(2026, 11, 1);
  const add = (entry) => records.push({ entry: { id: `e${records.length + 1}`, time: (time += 1500), ...entry } });
  const code = source(40).split("\n").slice(8, 20).join("\n");
  let began = "";
  while (records.length < count) {
    const n = records.length;
    if (n % 50 === 0) {
      began = `e${n + 1}`;
      add({ type: "user", parts: [{ type: "text", text: `Please look at part ${n / 50 + 1}, and say what is wrong with it.` }] });
    } else if (n % 50 === 49) add({ type: "turn", stopReason: "end_turn", began });
    else if (n % 5 === 1) add({ type: "thought", parts: [{ type: "text", text: "The list may be empty here. I should look at who calls it before I change anything." }] });
    else if (n % 5 === 2) add({ type: "tool", call: { id: `t${n}`, title: `Read \`src/file-${n}.ts\``, kind: "read", status: "completed", content: [], locations: [{ path: `/project/src/file-${n}.ts`, line: n }] } });
    else if (n % 5 === 3) add({ type: "tool", call: { id: `t${n}`, title: `Edit \`src/file-${n}.ts\``, kind: "edit", status: "completed", content: [{ type: "diff", path: `/project/src/file-${n}.ts`, oldText: code, newText: code.replace("found", `found${n}`) }], locations: [{ path: `/project/src/file-${n}.ts` }] } });
    else add({ type: "agent", parts: [{ type: "text", text: `**Part ${n}** calls \`collect${n}\` twice:\n\n- once when it opens\n- once for each change\n\n\`\`\`ts\n${n % 3 ? code : code.slice(0, 200)}\n\`\`\`\n\nOnly the first one waits, so the list can be empty. ${"I will change the second caller and run the tests again. ".repeat(1 + (n % 4))}` }] });
  }
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

/** An extension that greets. */
const TOY = {
  name: "toy",
  contributes: { commands: [{ command: "toy.greet", title: "Greet" }] },
  program: 'const vscode = require("vscode");\nexports.activate = ({ subscriptions }) => subscriptions.push(vscode.commands.registerCommand("toy.greet", (name) => `Hello ${name}, from ${process.platform}`));\n',
};

/** An extension with a program, as a VSIX file: a zip archive whose files are not made smaller. `more`: other files of it. */
export function makeVsix(file, { name, contributes, program, more = {} } = TOY) {
  const manifest = { name, publisher: "perf", version: "1.0.0", displayName: name[0].toUpperCase() + name.slice(1), engines: { vscode: "^1.80.0" }, main: "./main.js", activationEvents: contributes.commands.map(({ command }) => `onCommand:${command}`), contributes };
  const files = { "extension.vsixmanifest": "<PackageManifest/>", "extension/package.json": JSON.stringify(manifest), "extension/main.js": program, ...Object.fromEntries(Object.entries(more).map(([name, text]) => [`extension/${name}`, text])) };
  const parts = [];
  const list = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const [path, bytes] = [Buffer.from(name), Buffer.from(text)];
    // What both headers have: version, flags, method, time, date, checksum, size in the file and outside, length of the name and of the rest.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x21, 8);
    common.writeUInt32LE(crc32(bytes), 10);
    common.writeUInt32LE(bytes.length, 14);
    common.writeUInt32LE(bytes.length, 18);
    common.writeUInt16LE(path.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    const local = Buffer.concat([Buffer.from("PK\x03\x04"), common, path, bytes]);
    parts.push(local);
    list.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\0"), common, place, path]));
    at += local.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(list.length, 4);
  end.writeUInt16LE(list.length, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(at, 12);
  writeFileSync(file, Buffer.concat([...parts, directory, Buffer.from("PK\x05\x06"), end]));
}

/** Files that are only read. Nothing else of an extension is kept, so that no program of it is left. */
const PLAIN = new Set([".json", ".jsonc", ".tmlanguage", ".tmtheme", ".plist", ".svg", ".png", ".jpg", ".gif", ".woff", ".woff2", ".ttf", ".md", ".txt", ".yaml", ".yml", ".code-snippets"]);

/**
 * The `count` extensions that are downloaded most, as they are installed. They
 * have their own manifests, grammars, themes and so on, but not their
 * programs: those are other people's, and this is no container. The window
 * takes input before one of them would start, so that does not change how long
 * a start takes.
 */
export async function makeExtensions(cache, count) {
  const folder = join(cache, "extensions");
  const { extensions } = JSON.parse(readFileSync(join(here, "../compat/extensions.json"), "utf8"));
  const refused = new Set(JSON.parse(readFileSync(join(root, "src/extension-host/manifest/incompatible.json"), "utf8")).extensions.map(({ id }) => key(id)));
  const chosen = extensions.filter(({ id }) => !refused.has(key(id))).slice(0, count);
  const name = ({ id, version }) => `${key(id)}-${version}`;
  const made = join(folder, "installed.json");
  if (existsSync(made) && Object.keys(JSON.parse(readFileSync(made, "utf8")).extensions).join() === chosen.map(({ id }) => key(id)).join()) return folder;
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const installed = {};
  for (const one of chosen) {
    const { file } = await fetchVsix(one.id, one.version);
    const unpacked = mkdtempSync(join(cache, "unpack-"));
    try {
      const [program, ...args] = process.platform === "win32" ? [join(process.env.SystemRoot, "System32/tar.exe"), "-xf", file, "-C", unpacked, "extension"] : ["unzip", "-q", "-o", file, "extension/*", "-d", unpacked];
      execFileSync(program, args, { stdio: ["ignore", "ignore", "inherit"], maxBuffer: 2 ** 28 });
      const from = join(unpacked, "extension");
      const to = join(folder, name(one));
      cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter: keeps });
      const manifest = JSON.parse(readFileSync(join(to, "package.json"), "utf8").replace(/^﻿/, ""));
      if (manifest.main || manifest.browser) manifest.main = "./nothing.js";
      delete manifest.browser;
      // A program for the language's own program to load.
      delete manifest.contributes?.typescriptServerPlugins;
      writeFileSync(join(to, "package.json"), JSON.stringify(manifest));
      writeFileSync(join(to, "nothing.js"), "exports.activate = () => {};\n");
      installed[key(one.id)] = { id: one.id, version: one.version, folder: name(one), source: { kind: "file" }, installedAt: 1 };
    } finally {
      rmSync(unpacked, { recursive: true, force: true });
    }
  }
  writeFileSync(made, JSON.stringify({ extensions: installed, disabled: [] }, null, 2));
  return folder;
}

function keeps(path) {
  const inside = path.replaceAll("\\", "/");
  if (/\/node_modules(\/|$)/.test(inside.slice(inside.lastIndexOf("/extension/")))) return false;
  const found = lstatSync(path);
  return found.isDirectory() || (found.isFile() && PLAIN.has(extname(path).toLowerCase()));
}
