// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// One trial of the compatibility run (SRS EXT-13): starts the window and the
// extension host with one extension and those it needs, activates it, and
// prints what came of it. run.mjs starts this in a container.

import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { installedIn, RUNNER, startTestWindow } from "../../src/workbench/extensions/host/testWindow.node";
import { launchProgram } from "../../src/extension-host/node/launch.node";
import { makeExtension, writeFiles } from "../../src/extension-host/node/testFiles.node";
import { offText } from "../../src/extension-host/client/catalog";
import { extensionKey } from "../../src/extension-host/manifest/manifest";
import { extensionCatalog } from "../../src/workbench/extensions/extensionsService";
import { notificationList, notifications } from "../../src/workbench/notifications/notifications";
import { outputChannels } from "../../src/workbench/output/output";
import type { Trial } from "./trial";

const ACTIVATION_TIME = 60_000;

/** A small project that gives most extensions a reason to start. */
const PROJECT = {
  "README.md": "# A project\n\nSome text.\n",
  "package.json": `{ "name": "project", "version": "1.0.0" }\n`,
  "src/index.ts": "export const one: number = 1;\n",
  "src/app.js": "console.log(1);\n",
  "main.py": "print(1)\n",
  "index.html": "<!doctype html>\n<title>A page</title>\n",
  "style.css": "a { color: red; }\n",
  "data.json": `{ "a": 1 }\n`,
  "values.yaml": "a: 1\n",
  "main.go": "package main\n\nfunc main() {}\n",
  "src/main.rs": "fn main() {}\n",
  "Main.java": "class Main {}\n",
  "Dockerfile": "FROM scratch\n",
};

const within = <T>(promise: Promise<T>, time: number, what: string): Promise<T> =>
  Promise.race([promise, new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`${what} took more than ${time / 1000} seconds.`)), time))]);

it("tries an extension", async () => {
  const id = process.env.TRIAL_EXTENSION!;
  const home = join(homedir(), "app");
  const folder = join(homedir(), "project");
  await writeFiles(folder, PROJECT);
  const extensions = [];
  for (const name of (await readdir("/app/src-tauri/resources/extensions", { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)) {
    extensions.push(await installedIn(join("/app/src-tauri/resources/extensions", name), { kind: "builtin" }));
  }
  for (const name of await readdir(join(homedir(), "extensions"))) extensions.push(await installedIn(join(homedir(), "extensions", name, "extension")));
  const { path } = await makeExtension(join(homedir(), "runner"), "runner", { manifest: { activationEvents: ["*", "onCommand:run"] }, files: { "extension.js": RUNNER } });
  extensions.push(await installedIn(path));

  const found: Trial = { id, activated: false, time: 0, errors: [], missing: [], commands: 0, withoutProgram: [], notices: [] };
  const said = new Set<string>();
  const opened = await startTestWindow({ home, folder, extensions, launch: (on) => launchProgram(process.execPath, "/app/host/main.mjs", on) });
  const entry = extensionCatalog.entries.value.find((one) => extensionKey(one.id) === extensionKey(id));
  const manifest = entry?.manifest;
  const contributed = ((manifest?.contributes as { commands?: { command?: string }[] } | undefined)?.commands ?? []).flatMap(({ command }) => command ?? []);
  found.commands = contributed.length;
  if (!entry || !manifest || entry.off) {
    found.off = entry?.off ? offText(entry.off) : "Its manifest cannot be read.";
  } else {
    const run = (body: string, args: object = {}) => opened.run("run", body, args);
    // Some start only once the user has read what they say.
    const reader = setInterval(() => {
      for (const { id, message } of notificationList.peek()) {
        said.add(message);
        notifications.close(id);
      }
    }, 5000);
    try {
      await within(run("return 1"), ACTIVATION_TIME, "The start of the extension host");
      const from = Date.now();
      await within(run("await vscode.extensions.getExtension(args.id).activate()", { id }), ACTIVATION_TIME, "Its activation");
      found.time = Date.now() - from;
      found.activated = true;
      // What it does right after that can go wrong as well.
      await new Promise((done) => setTimeout(done, 3000));
      const known = new Set((await within(run("return vscode.commands.getCommands(true)"), 10_000, "The list of commands")) as string[]);
      // One that only opens a menu or comes with another extension has none either.
      found.withoutProgram = manifest.main ? contributed.filter((command) => !known.has(command)) : [];
    } catch (error) {
      found.failure = String((error as Error)?.message ?? error);
    }
    clearInterval(reader);
    found.stopped = opened.host()?.process.exitCode !== null || undefined;
  }

  const log = outputChannels.peek().find((channel) => channel.name === "Extension Host")?.lines.peek() ?? [];
  const missing = new Set<string>();
  for (const line of log) {
    for (const [, name] of line.matchAll(/vscode\.([\w.]+) does not work in Twominal Code yet/g)) missing.add(name!);
    if (/\[error\]/.test(line)) found.errors.push(line.replace(/^\S+ /, "").slice(0, 400));
  }
  found.missing = [...missing].sort();
  found.notices = [...said].map((message) => message.slice(0, 300));
  if (process.env.TRIAL_LOG) console.log(log.join("\n"));
  process.stdout.write(`\nTRIAL ${JSON.stringify(found)}\n`);
  await opened.dispose();
});
