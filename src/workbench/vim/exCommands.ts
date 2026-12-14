// Vim's commands for files, tabs and groups (SRS VIM-6). The engine brings
// those that only edit: `:s`, `:g`, `:sort`, `:noh`, a line number.

import { t } from "../../base/l10n";
import { dirname, resolvePath } from "../../base/paths";
import { backups } from "../../editor-core/backups";
import { encode } from "../../editor-core/encoding";
import type { TextFile } from "../../editor-core/textFile";
import type { VimAdapter } from "../../editor-core/vim/adapter";
import { Vim } from "../../editor-core/vim/engine";
import { errorMessage, stat, writeFile } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { revertFile, saveAll, saveFile, saveTo } from "../editor/editorActions";
import { editors, inputFile, isDirty } from "../editor/editors";
import type { Direction } from "../editor/grid";
import { product } from "../product";
import { workspaceFolder } from "../workspace";
import { say } from "./commandLine";

interface Ex {
  cm: VimAdapter;
  /** With `!`. */
  force: boolean;
  argument: string;
}

type Run = (ex: Ex) => unknown;

const UNSAVED = t("E37: No write since last change (add ! to override)");

const activeFile = (): TextFile | undefined => {
  const input = editors.activeInput;
  return input && inputFile(input);
};

/** The path that an argument names: from the home folder, the workspace, or the file's own folder. */
function toPath(argument: string): string {
  const file = activeFile()?.path;
  const path = argument.replace(/\\([ %#])/g, "$1").replace(/^%$/, file ?? "%");
  const home = product.paths.homeDir;
  if (home && /^~(?=$|[/\\])/.test(path)) return resolvePath(home, `.${path.slice(1)}`);
  const base = workspaceFolder() ?? (file && dirname(file)) ?? home;
  return base ? resolvePath(base, path) : path;
}

/** Resolves true once the file is saved. */
async function write({ cm, force, argument }: Ex): Promise<boolean> {
  const file = activeFile();
  if (!file) {
    say(cm, t("E382: There is no file to write here"));
    return false;
  }
  const target = argument ? toPath(argument) : file.path;
  if (!argument || target === file.path) {
    if (!force || file.isUntitled) return saveFile(file);
    await file.save({ overwrite: true });
    return true;
  }
  if (!force && (await stat(target!).then(() => true, () => false))) {
    say(cm, t("E13: File exists (add ! to override)"));
    return false;
  }
  // A file without a name takes this one. Any other is only copied there.
  if (file.isUntitled) return (await saveTo(file, target!)) !== undefined;
  await backups.ensure(file);
  await writeFile(target!, await encode(file.model.getValue(), file.encoding.value, false), { mkdirp: true, sync: true });
  say(cm, t('"{0}" written', argument));
  return true;
}

/** Closes the tab, unless that would lose changes. */
async function quit({ cm, force }: Pick<Ex, "cm" | "force">): Promise<void> {
  const group = editors.activeGroup.peek();
  const entry = group.active.peek();
  if (!entry) return editors.removeGroup(group);
  await editors.close(group, [entry], async () => {
    if (!force) say(cm, UNSAVED);
    return force;
  });
}

async function quitAll({ cm, force }: Pick<Ex, "cm" | "force">): Promise<void> {
  if (!force && editors.groups.peek().some((g) => g.editors.peek().some((e) => isDirty(e.input)))) return say(cm, UNSAVED);
  for (const group of editors.groups.peek()) await editors.close(group, group.editors.peek(), async () => true);
}

async function saveAllThen(then: () => unknown): Promise<void> {
  await saveAll();
  if (!editors.groups.peek().some((g) => g.editors.peek().some((e) => isDirty(e.input)))) await then();
}

async function edit({ cm, force, argument }: Ex): Promise<void> {
  if (argument) {
    await editors.openFile(toPath(argument), { preview: false, allowMissing: true });
    return;
  }
  const file = activeFile();
  if (!file) return;
  if (file.dirty.peek() && !force) return say(cm, UNSAVED);
  if (!file.isUntitled) await revertFile(file);
}

const split = (direction: Direction, empty = false): Run => async ({ argument }) => {
  // From the folder of the file shown now, not in the new group.
  const path = argument && toPath(argument);
  const group = editors.splitGroup(editors.activeGroup.peek(), direction, !path && !empty);
  if (path) await editors.openFile(path, { group, preview: false, allowMissing: true });
  else if (empty) await executeCommand("workbench.action.files.newUntitledFile");
};

const command = (id: string): Run => () => executeCommand(id);

/** Each command's name, and the shortest form that means it. */
const COMMANDS: [name: string, short: string, run: Run][] = [
  ["write", "w", write],
  ["update", "up", (ex) => (ex.argument || activeFile()?.dirty.peek() ? write(ex) : undefined)],
  ["wall", "wa", () => saveAll()],
  ["wq", "wq", async (ex) => (await write(ex)) && quit({ cm: ex.cm, force: false })],
  ["xit", "x", async (ex) => ((!ex.argument && activeFile()?.dirty.peek() === false) || (await write(ex))) && quit({ cm: ex.cm, force: false })],
  ["exit", "exi", async (ex) => ((!ex.argument && activeFile()?.dirty.peek() === false) || (await write(ex))) && quit({ cm: ex.cm, force: false })],
  ["wqall", "wqa", ({ cm }) => saveAllThen(() => quitAll({ cm, force: false }))],
  ["xall", "xa", ({ cm }) => saveAllThen(() => quitAll({ cm, force: false }))],
  ["quit", "q", quit],
  ["qall", "qa", quitAll],
  ["edit", "e", edit],
  ["split", "sp", split("down")],
  ["vsplit", "vs", split("right")],
  ["new", "new", split("down", true)],
  ["vnew", "vne", split("right", true)],
  ["bnext", "bn", command("workbench.action.nextEditorInGroup")],
  ["bprevious", "bp", command("workbench.action.previousEditorInGroup")],
  ["bNext", "bN", command("workbench.action.previousEditorInGroup")],
  ["bfirst", "bf", command("workbench.action.openEditorAtIndex1")],
  ["blast", "bl", command("workbench.action.lastEditorInGroup")],
  ["bdelete", "bd", quit],
  ["tabedit", "tabe", (ex) => (ex.argument ? edit(ex) : executeCommand("workbench.action.files.newUntitledFile"))],
  ["tabnew", "tabnew", (ex) => (ex.argument ? edit(ex) : executeCommand("workbench.action.files.newUntitledFile"))],
  ["tabnext", "tabn", command("workbench.action.nextEditorInGroup")],
  ["tabprevious", "tabp", command("workbench.action.previousEditorInGroup")],
  ["tabclose", "tabc", quit],
  ["close", "clo", command("workbench.action.closeGroup")],
  ["only", "on", command("workbench.action.joinAllGroups")],
];

/** A new group takes the keyboard in the next frame. There is none while the window is hidden. */
const viewsShown = (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
    setTimeout(resolve, 100);
  });

/** Gives the engine the commands. `hold` keeps later keys back until a promise is done. */
export function defineExCommands(hold: (wait: Promise<void>) => void): void {
  for (const [name, short, run] of COMMANDS) {
    Vim.defineEx(name, short, ((cm: VimAdapter, params: { argString?: string }) => {
      const [, bang, argument] = /^(!?)\s*([^]*?)\s*$/.exec(params.argString ?? "")!;
      const result = (async () => {
        await run({ cm, force: !!bang, argument });
        await viewsShown();
      })();
      hold(result.catch((err) => say(cm, errorMessage(err))));
    }) as never);
  }
}
