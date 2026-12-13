// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// One trial of the compatibility run (SRS EXT-13): starts the window and the
// extension host with one extension and those it needs, activates it, and
// prints what came of it. run.mjs starts this in a container.

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow } from "../../src/workbench/extensions/host/testWindow.node";
import { launchProgram } from "../../src/extension-host/node/launch.node";
import { makeExtension, writeFiles } from "../../src/extension-host/node/testFiles.node";
import { offText } from "../../src/extension-host/client/catalog";
import { activationEvents } from "../../src/extension-host/manifest/activation";
import { extensionKey, type ExtensionManifest } from "../../src/extension-host/manifest/manifest";
import { extensionCatalog } from "../../src/workbench/extensions/extensionsService";
import { holds } from "../../src/workbench/menus";
import { notificationList, notifications } from "../../src/workbench/notifications/notifications";
import { outputChannels } from "../../src/workbench/output/output";
import type { Trial } from "./trial";

vi.setConfig({ testTimeout: 330_000 });
const BUILTIN = "/app/src-tauri/resources/extensions";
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
  "CMakeLists.txt": "cmake_minimum_required(VERSION 3.20)\nproject(app C)\nadd_executable(app main.c)\n",
  "main.c": "int main(void) { return 0; }\n",
  "index.php": "<?php echo 1;\n",
  "app.rb": "puts 1\n",
  "main.dart": "void main() {}\n",
  "query.sql": "SELECT 1;\n",
  "data.xml": "<a><b/></a>\n",
  "data.csv": "a,b\n1,2\n",
  "main.tf": "locals {\n  a = 1\n}\n",
  "schema.prisma": "model A {\n  id Int @id\n}\n",
  "App.vue": "<template><p>1</p></template>\n",
};

/** The parts of the window that extensions reach with commands, in the order of src/main.tsx. */
async function startParts(): Promise<void> {
  const { setWasmLoader } = await import("../../src/editor-core/textmate");
  setWasmLoader(async () => new Uint8Array(await readFile("/app/node_modules/vscode-oniguruma/release/onig.wasm")).buffer);
  (await import("../../src/workbench/layout/layoutContribution")).startLayout();
  (await import("../../src/workbench/window/windowContribution")).startWindowCommands();
  (await import("../../src/workbench/output/outputContribution")).startOutput();
  (await import("../../src/workbench/markers/markersContribution")).startProblems();
  (await import("../../src/workbench/explorer/explorerContribution")).startExplorer();
  (await import("../../src/workbench/search/searchContribution")).startSearch();
  (await import("../../src/workbench/terminal/terminalContribution")).startTerminal();
  (await import("../../src/workbench/tasks/tasksContribution")).startTasks();
  (await import("../../src/workbench/debug/debugContribution")).startDebug();
  (await import("../../src/workbench/scm/scmContribution")).startScm();
  (await import("../../src/workbench/timeline/timelineContribution")).startTimeline();
  (await import("../../src/workbench/testing/testingContribution")).startTesting();
  (await import("../../src/workbench/comments/commentsContribution")).startComments();
  (await import("../../src/workbench/accounts/accountsContribution")).startAccounts();
  (await import("../../src/workbench/extensions/extensionsContribution")).startExtensions();
  (await import("../../src/workbench/agents/agentsContribution")).startAgents();
}

const pause = (time: number) => new Promise<void>((done) => setTimeout(done, time));
type Run = (body: string, args?: object) => Promise<unknown>;

/**
 * Uses what it adds, as somebody would who has just installed it: opens files
 * of its languages, asks what there is to know about them, and looks at its
 * views. What goes wrong is in the log, or is told here.
 */
async function tryOut(run: Run, manifest: ExtensionManifest, found: Trial): Promise<void> {
  const contributes = manifest.contributes as { languages?: { id?: string }[]; views?: Record<string, { id?: string; when?: string }[]> } | undefined;
  const own = new Set([...(contributes?.languages ?? []).map(({ id }) => id), ...[...activationEvents(manifest)].map((event) => /^onLanguage:(.+)$/.exec(event)?.[1])]);
  for (const file of Object.keys(PROJECT)) {
    const asked = await run(
      `const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, args.file);
       const document = await vscode.workspace.openTextDocument(uri);
       if (!args.own.includes(document.languageId)) return false;
       await vscode.window.showTextDocument(document);
       await new Promise((done) => setTimeout(done, 1000));
       const at = new vscode.Position(0, 2);
       const limit = (asked) => Promise.race([asked, new Promise((done) => setTimeout(done, 5000))]);
       await limit(vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", uri));
       await limit(vscode.commands.executeCommand("vscode.executeHoverProvider", uri, at));
       await limit(vscode.commands.executeCommand("vscode.executeCompletionItemProvider", uri, at));
       await limit(vscode.commands.executeCommand("vscode.executeFormatDocumentProvider", uri, { tabSize: 2, insertSpaces: true }));
       return true;`,
      { file, own: [...own] },
    );
    if (asked) found.tried.files++;
  }
  for (const { id, when } of Object.values(contributes?.views ?? {}).flat()) {
    if (!id || !holds(when)) continue;
    await run("await vscode.commands.executeCommand(args.id + '.focus')", { id });
    await pause(500);
    found.tried.views++;
  }
  await pause(1000);
}

const within = <T>(promise: Promise<T>, time: number, what: string): Promise<T> =>
  Promise.race([promise, new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`${what} took more than ${time / 1000} seconds.`)), time))]);

it("tries an extension", async () => {
  const id = process.env.TRIAL_EXTENSION!;
  const home = join(homedir(), "app");
  const folder = join(homedir(), "project");
  await writeFiles(folder, PROJECT);
  const extensions = [];
  // The packages that they share are there, too.
  for (const name of await readdir(BUILTIN)) if (existsSync(join(BUILTIN, name, "package.json"))) extensions.push(await installedIn(join(BUILTIN, name), { kind: "builtin" }));
  for (const name of await readdir(join(homedir(), "extensions"))) extensions.push(await installedIn(join(homedir(), "extensions", name, "extension")));
  const { path } = await makeExtension(join(homedir(), "runner"), "runner", { manifest: { activationEvents: ["*", "onCommand:run"] }, files: { "extension.js": RUNNER } });
  extensions.push(await installedIn(path));

  const found: Trial = { id, activated: false, time: 0, errors: [], proposals: [], commands: 0, withoutProgram: [], tried: { files: 0, views: 0 }, notices: [] };
  const said = new Set<string>();
  const opened = await startTestWindow({ home, folder, extensions, more: startParts, launch: (on) => launchProgram(process.execPath, "/app/host/main.mjs", on) });
  const entry = extensionCatalog.entries.value.find((one) => extensionKey(one.id) === extensionKey(id));
  const manifest = entry?.manifest;
  const contributed = ((manifest?.contributes as { commands?: { command?: string }[] } | undefined)?.commands ?? []).flatMap(({ command }) => command ?? []);
  found.commands = contributed.length;
  found.proposals = [...(manifest?.proposals ?? [])];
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
      await pause(3000);
      const known = new Set((await within(run("return vscode.commands.getCommands(true)"), 10_000, "The list of commands")) as string[]);
      // One that only opens a menu or comes with another extension has none either.
      await within(tryOut(run, manifest, found), 120_000, "To try it out");
      found.withoutProgram = manifest.main ? contributed.filter((command) => !known.has(command)) : [];
    } catch (error) {
      found.failure = String((error as Error)?.message ?? error);
    }
    clearInterval(reader);
    found.stopped = opened.host()?.process.exitCode !== null || undefined;
  }

  const log = outputChannels.peek().find((channel) => channel.name === "Extension Host")?.lines.peek() ?? [];
  for (const line of log) if (/\[error\]/.test(line)) found.errors.push(line.replace(/^\S+ /, "").slice(0, 400));
  for (const line of outputChannels.peek().find((channel) => channel.id === "main")?.lines.peek() ?? []) if (/\[error\]/i.test(line)) found.errors.push(`The window: ${line.slice(0, 400)}`);
  found.notices = [...said].map((message) => message.slice(0, 300));
  if (process.env.TRIAL_LOG) console.log(log.join("\n"));
  process.stdout.write(`\nTRIAL ${JSON.stringify(found)}\n`);
  await opened.dispose();
});
