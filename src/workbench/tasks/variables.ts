// Variables in tasks.json and launch.json (SRS WB-12), as VS Code resolves
// them: ${workspaceFolder}, ${file} and the rest from the active editor,
// ${env:NAME}, ${config:setting}, ${input:id} (asked once per run) and
// ${command:id} (a command that returns the value). An unknown variable is
// left as it is, as in VS Code.

import { basename, dirname, extname, relativePath } from "../../base/paths";

export interface VariableFolder {
  path: string;
  name: string;
}

export interface VariableContext {
  /** The folder the task or configuration belongs to; none for a workspace-file task. */
  folder?: VariableFolder;
  folders: readonly VariableFolder[];
  /** The active editor's file. */
  file?: string;
  lineNumber?: number;
  columnNumber?: number;
  selectedText?: string;
  env: Readonly<Record<string, string | undefined>>;
  userHome?: string;
  /** ${cwd}: the task's working folder. */
  cwd?: string;
  pathSeparator?: string;
  /** ${defaultBuildTask}. */
  defaultBuildTask?: string;
  config(key: string, folder?: string): unknown;
  /** The value of an input; undefined when the person cancels. */
  input?(id: string): Promise<string | undefined>;
  /** Runs a command for ${command:id}; throws if no such command. `value`: what it stands in, as it is written. */
  command?(id: string, value: unknown): Promise<unknown>;
}

/** A variable that cannot be resolved; the message is VS Code's. */
export class VariableError extends Error {}

/** The person cancelled an input. */
export class VariableCancelled extends Error {
  constructor() {
    super("Cancelled");
  }
}

const VARIABLE = /\$\{(.*?)\}/g;

/**
 * Resolves the variables in every string of `value` (object keys stay as
 * they are). `asked` keeps the answers to inputs and commands, so calls for
 * one run share them.
 */
export async function resolveVariables<T>(value: T, context: VariableContext, asked = new Map<string, string>()): Promise<T> {
  // Inputs and commands first, in order, each asked once.
  await collectInteractive(value, context, asked, value);
  return resolveAny(value, context, asked) as T;
}

async function collectInteractive(value: unknown, context: VariableContext, asked: Map<string, string>, whole: unknown): Promise<void> {
  if (typeof value === "string") {
    for (const match of value.matchAll(VARIABLE)) {
      const id = match[1]!;
      if (asked.has(id)) continue;
      const [name, argument] = split(id);
      if (name === "input") {
        if (!argument) continue;
        if (!context.input) throw new VariableError(`Variable ${id} can not be resolved: there are no inputs.`);
        const result = await context.input(argument);
        if (result === undefined) throw new VariableCancelled();
        asked.set(id, result);
      } else if (name === "command") {
        if (!argument) continue;
        let result: unknown;
        try {
          if (!context.command) throw new Error("commands cannot be run here");
          result = await context.command(argument, whole);
        } catch (error) {
          if (error instanceof VariableCancelled) throw error;
          throw new VariableError(`Variable ${id} can not be resolved: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (result === undefined) throw new VariableCancelled();
        if (typeof result !== "string" && typeof result !== "number" && typeof result !== "boolean") {
          throw new VariableError(`Variable ${id} can not be resolved because the command has no value.`);
        }
        asked.set(id, String(result));
      }
    }
  } else if (Array.isArray(value)) {
    for (const item of value) await collectInteractive(item, context, asked, whole);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) await collectInteractive(item, context, asked, whole);
  }
}

function resolveAny(value: unknown, context: VariableContext, asked: Map<string, string>): unknown {
  if (typeof value === "string") return resolveString(value, context, asked);
  if (Array.isArray(value)) return value.map((v) => resolveAny(v, context, asked));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveAny(v, context, asked)]));
  return value;
}

function split(id: string): [string, string | undefined] {
  const index = id.indexOf(":");
  // ${:} is the path list separator; ${/} the path separator.
  if (index <= 0) return [id, undefined];
  return [id.slice(0, index), id.slice(index + 1)];
}

export function resolveString(text: string, context: VariableContext, asked: ReadonlyMap<string, string> = new Map()): string {
  return text.replace(VARIABLE, (match, id: string) => {
    const known = asked.get(id);
    if (known !== undefined) return known;
    const value = resolveOne(id, context);
    return value ?? match;
  });
}

function resolveOne(id: string, context: VariableContext): string | undefined {
  const [name, argument] = split(id);
  const fail = (message: string): never => {
    throw new VariableError(message);
  };
  const filePath = () => context.file ?? fail(`Variable ${id} can not be resolved. Please open an editor.`);
  const folderOf = (kind: string): string => {
    if (argument) {
      const folder = context.folders.find((f) => f.name === argument);
      return folder?.path ?? fail(`Variable ${kind} can not be resolved. No such folder '${argument}'.`);
    }
    if (context.folder) return context.folder.path;
    if (context.folders.length > 1) fail(`Variable ${kind} can not be resolved in a multi folder workspace. Scope this variable using ':' and a workspace folder name.`);
    return context.folders[0]?.path ?? fail(`Variable ${kind} can not be resolved. Please open a folder.`);
  };
  const fileFolder = () => {
    const file = filePath();
    const folder = [...context.folders].sort((a, b) => b.path.length - a.path.length).find((f) => file === f.path || file.startsWith(f.path.replace(/[\\/]+$/, "") + (context.pathSeparator ?? "/")));
    return folder?.path ?? fail(`Variable ${id}: can not find workspace folder of '${basename(file)}'.`);
  };
  const sep = context.pathSeparator ?? "/";
  switch (name) {
    case "env":
      if (!argument) fail(`Variable ${id} can not be resolved because no environment variable name is given.`);
      return context.env[argument!] ?? "";
    case "config": {
      if (!argument) fail(`Variable ${id} can not be resolved because no settings name is given.`);
      const value = context.config(argument!, context.folder?.path);
      if (value === undefined) fail(`Variable ${id} can not be resolved because setting '${argument}' not found.`);
      if (value !== null && typeof value === "object") fail(`Variable ${id} can not be resolved because '${argument}' is a structured value.`);
      return String(value);
    }
    case "input":
    case "command":
      // Resolved before; one with no id stays as written.
      return undefined;
    case "workspaceRoot":
    case "workspaceFolder":
      return folderOf("workspaceFolder");
    case "workspaceRootFolderName":
    case "workspaceFolderBasename":
      return basename(folderOf("workspaceFolderBasename"));
    case "cwd":
      return context.cwd ?? folderOf("cwd");
    case "userHome":
      return context.userHome ?? fail(`Variable ${id} can not be resolved. UserHome path is not defined`);
    case "lineNumber":
      return context.lineNumber ? String(context.lineNumber) : fail(`Variable ${id} can not be resolved. Make sure to have a line selected in the active editor.`);
    case "columnNumber":
      return context.columnNumber ? String(context.columnNumber) : fail(`Variable ${id} can not be resolved. Make sure to have a column selected in the active editor.`);
    case "selectedText":
      return context.selectedText || fail(`Variable ${id} can not be resolved. Make sure to have some text selected in the active editor.`);
    case "file":
      return filePath();
    case "fileWorkspaceFolder":
      return fileFolder();
    case "fileWorkspaceFolderBasename":
      return basename(fileFolder());
    case "relativeFile":
      if (context.folder || argument) return relativePath(folderOf("relativeFile"), filePath()) ?? filePath();
      return filePath();
    case "relativeFileDirname": {
      const dir = dirname(filePath());
      if (context.folder || argument) {
        const rel = relativePath(folderOf("relativeFileDirname"), dir) ?? dir;
        return rel === "" ? "." : rel;
      }
      return dir;
    }
    case "fileDirname":
      return dirname(filePath());
    case "fileExtname":
      return extname(filePath());
    case "fileBasename":
      return basename(filePath());
    case "fileBasenameNoExtension": {
      const base = basename(filePath());
      return base.slice(0, base.length - extname(base).length);
    }
    case "fileDirnameBasename":
      return basename(dirname(filePath()));
    case "pathSeparator":
    case "/":
      return sep;
    case "pathListSeparator":
    case ":":
      return sep === "\\" ? ";" : ":";
    case "defaultBuildTask":
      return context.defaultBuildTask;
    default:
      return undefined;
  }
}
