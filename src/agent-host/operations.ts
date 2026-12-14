// What an agent is about to do, worked out from what it says about a tool
// call: which files, which command, and whether any of it is outside the
// workspace (SRS ACP-14). A tool call's title is the agent's own words, so it
// is shown but nothing is decided by it.

import { isEqualOrParent, isWindowsPath, join, relative, resolvePath } from "../base/paths";
import { PROFILES } from "./profiles";
import { object, text } from "./protocol/read";
import type { ToolCall, ToolContent, ToolKind } from "./protocol/types";

/** A file or folder an operation touches. */
export interface Target {
  /** As the agent wrote it. */
  path: string;
  /** Where it leads, with symbolic links followed. */
  real: string;
  /** The same file by the name the workspace has for it, for opening it. */
  file: string;
  outside: boolean;
  /** It decides what programs run: Git hooks, editor and agent settings. */
  guarded: boolean;
}

export interface Operation {
  kind: ToolKind;
  title: string;
  command?: string;
  targets: Target[];
  /** What the tool gets, if nothing else says what it would do. */
  input?: unknown;
}

/** The folders an agent may work in, and how to find where a path leads. */
export interface Boundary {
  /** The workspace's folders. */
  roots: readonly string[];
  /** What relative paths are relative to. */
  cwd: string;
  home?: string;
  realPaths(paths: string[]): Promise<string[]>;
}

// Names that make a file guarded, wherever in the workspace it is.
const GUARDED_FOLDERS = new Set([
  ...PROFILES.flatMap(({ folders }) => folders),
  ".git", ".vscode", ".twominal", ".agents", ".cursor", ".zed", ".idea", ".husky", ".githooks", ".ssh", ".github",
  // Where this app keeps its settings and what the user trusts, if the workspace is around it.
  "com.twominal.code",
]);
const GUARDED_FILES = new Set([
  ".mcp.json", "mcp.json", ".envrc", ".gitconfig", ".npmrc", ".bashrc", ".bash_profile", ".profile", ".zshrc", ".zshenv", ".zprofile", ".zlogin",
]);

function isGuarded(real: string, root: string): boolean {
  // Windows leaves out dots and spaces at the end of a name, and ":" begins the name of a part of the file.
  const named = (part: string) => (isWindowsPath(root) ? part.replace(/:.*$/, "").replace(/[. ]+$/, "") : part);
  const parts = (relative(root, real) ?? "").toLowerCase().split("/").map(named);
  const name = parts.at(-1) ?? "";
  return parts.some((part) => GUARDED_FOLDERS.has(part)) || GUARDED_FILES.has(name) || name.endsWith(".code-workspace");
}

/** Finds where paths lead, and which are outside the workspace. */
export async function resolveTargets(paths: readonly string[], boundary: Boundary): Promise<Target[]> {
  const given = [...new Set(paths.filter((path) => path.trim()))];
  if (!given.length) return [];
  const absolute = given.map((path) => {
    const expanded = path.replace(/^(~|\$HOME|\$\{HOME\})(?=$|[\\/])/, () => boundary.home ?? "~");
    // "C:x" is in whatever folder that drive is at. Nobody knows it here, so it is not inside.
    const onDrive = isWindowsPath(boundary.cwd) ? /^[a-zA-Z]:/ : /^[a-zA-Z]:[\\/]/;
    return /^[\\/]/.test(expanded) || onDrive.test(expanded) ? expanded : join(boundary.cwd, expanded);
  });
  const all = [...boundary.roots, ...absolute];
  const real = await boundary.realPaths(all).catch(() => undefined);
  const roots = real ? real.slice(0, boundary.roots.length) : [];
  return given.map((path, index) => {
    const at = real?.[boundary.roots.length + index];
    // A path that cannot be followed is not known to be inside.
    if (at === undefined) {
      const guess = resolvePath(boundary.cwd, absolute[index]);
      return { path, real: guess, file: guess, outside: true, guarded: false };
    }
    const root = roots.findIndex((folder) => isEqualOrParent(at, folder));
    if (root < 0) return { path, real: at, file: at, outside: true, guarded: false };
    // The workspace may have been opened through a link itself.
    const file = join(boundary.roots[root], relative(roots[root], at) ?? "");
    return { path, real: at, file, outside: false, guarded: isGuarded(at, roots[root]) };
  });
}

// The names agents give to paths in a tool call's input.
const PATH_KEY = /^(file_?path|abs(olute)?_?path|path|paths|file|files|file_?name|target_file|notebook_path|directory|dir|folder|old_path|new_path|source_path|destination_path|cwd|workdir|working_directory)$/i;
const FOLDER_KEY = /^(cwd|workdir|working_directory|directory|dir)$/i;

function inputPaths(input: unknown, keys: RegExp): string[] {
  const found: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string" && value && value.length < 4096 && !value.includes("\n") && !/^[a-z][a-z0-9+.-]+:\/\//i.test(value)) found.push(value);
  };
  for (const [key, value] of Object.entries(object(input) ?? {})) {
    if (keys.test(key)) (Array.isArray(value) ? value : [value]).forEach(add);
    // A map from paths to what changes in each.
    else if (key === "changes" && keys === PATH_KEY) Object.keys(object(value) ?? {}).forEach(add);
  }
  return found;
}

/** Whether a tool call is one that changes files, by what it says of itself. */
export const changesFiles = (call: ToolCall): boolean => ["edit", "delete", "move"].includes(call.kind) || call.content.some((item) => item.type === "diff");

/** The command line of a tool call that runs one. */
export function commandOf(call: Pick<ToolCall, "kind" | "title" | "rawInput">): string | undefined {
  const input = object(call.rawInput);
  for (const key of ["command", "cmd", "script"]) {
    const value = input?.[key];
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value) && value.length && value.every((word) => typeof word === "string")) {
      const args = object(input)?.args;
      return [...value, ...(Array.isArray(args) ? args.filter((arg) => typeof arg === "string") : [])].join(" ");
    }
  }
  return call.kind === "execute" ? call.title.replace(/^`([^]*)`$/, "$1") || undefined : undefined;
}

const QUIET_DEVICE = /^\/dev\/(null|zero|random|urandom|stdin|stdout|stderr|tty|fd\/\d+)$/;

/** Variables that have a place in them on Windows, and about where that is. It is outside in any case. */
const PLACES: Readonly<Record<string, string>> = {
  userprofile: "~", homepath: "~", home: "~", appdata: "~/AppData/Roaming", localappdata: "~/AppData/Local", temp: "~/AppData/Local/Temp", tmp: "~/AppData/Local/Temp", onedrive: "~/OneDrive",
  systemroot: "C:/Windows", windir: "C:/Windows", programdata: "C:/ProgramData", allusersprofile: "C:/ProgramData", programfiles: "C:/PROGRA~1", public: "C:/Users/Public", systemdrive: "C:",
};

// What looks like a path in the root folder and is an option, for programs that have such options.
// Git Bash has some of the second kind too, and there "/c" and "/d" are drives.
const SWITCHES: readonly [programs: RegExp, options: RegExp][] = [
  [/^(findstr|robocopy|xcopy|msbuild|taskkill|tasklist|icacls|schtasks|reg|attrib|where|cl|csc|signtool)$/, /^\/[\w?+-]+$/],
  [/^(dir|del|erase|rd|rmdir|copy|move|start|tree|mklink)$/, /^\/([abe-z?]|[a-z]{2}|-[a-z])$/i],
  [/^cmd$/, /^\/[a-z?]$/i],
];

/** A command for Windows, with the places in it written as paths: for cmd, PowerShell and Git Bash. */
function plainOnWindows(command: string): string {
  const place = (text: string, ...names: (string | undefined)[]) => PLACES[names.slice(0, 3).find(Boolean)!.toLowerCase()] ?? text;
  return command
    .replace(/%homedrive%(?=%homepath%)/gi, "")
    .replace(/%(\w+)(?:\(x86\))?%|\$\{(?:env:)?(\w+)(?:\(x86\))?\}|\$(?:env:)?(\w+)/gi, place)
    .replace(/\b(cd|chdir)\s+\/d\s+(?=[^\s;&|])/gi, "$1 ")
    .replace(/(^|[\s"'`=(;|&<>,])\/([a-zA-Z])(?=\/)/g, "$1$2:")
    // A program's own place, as below.
    .replace(/(^|[;&|(]\s*)(?:&\s*)?(?:"[a-z]:[\\/]+(?:windows[\\/]+(?:system32|syswow64)|program files(?: \(x86\))?)[\\/][^"*?]*\.exe"|[a-z]:[\\/]+windows[\\/]+(?:system32|syswow64)[\\/][^\s"*?]*\.exe)(?=\s|$)/gi, (text, start: string) => (/\.\.[\\/]/.test(text) ? text : start));
}

/** A folder as a pattern: on Windows in any case, and with either separator. */
function patternOf(folder: string): string {
  const exact = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return isWindowsPath(folder) ? folder.split(/[\\/]+/).map(exact).join("[\\\\/]+") : exact(folder);
}

/**
 * The paths a command names that may lie outside the workspace: absolute
 * ones, ones under the home folder, and ones with "..". This reads the text,
 * it does not run it, so a command that builds a path can hide it.
 */
export function commandPaths(command: string, roots: readonly string[], windows = roots.some(isWindowsPath)): string[] {
  let rest = windows ? plainOnWindows(command) : command;
  // Paths in the workspace are fine, also ones with spaces.
  for (const root of roots) {
    const folder = root.replace(/[\\/]+$/, "");
    if (!folder) continue;
    rest = rest.replace(new RegExp(`${patternOf(folder)}(?=$|[\\\\/\\s"'\`;|&)<>,:])`, windows ? "gi" : "g"), ".");
  }
  // A program's own place is no access: /usr/bin/git is git.
  rest = rest.replace(/(^|[;&|(]\s*)(?:\/usr\/local|\/opt\/homebrew|\/usr)?\/s?bin\/(?=[\w.+-]+(?:\s|$))/g, "$1");
  const found = new Set<string>();
  for (const part of windows ? rest.split(/[\n;&|]+/) : [rest]) {
    const program = /^[\s("]*(?:[^\s"]*[\\/])?([\w-]+)/.exec(part)?.[1]?.toLowerCase() ?? "";
    const isOption = (path: string) => windows && SWITCHES.some(([programs, options]) => programs.test(program) && options.test(path));
    for (const word of part.split(/[\s;|&()<>"'`=,]+/)) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word)) continue;
      // A colon parts two paths, but on Windows the one after a single letter is a drive's.
      const pieces = windows ? word.replace(/^(@|-[A-Za-z](?=[A-Za-z]:[\\/]))/, "").split(/(?<=[^:]{2}):(?![\\/]{2})/) : word.split(/:(?![\\/]{2})/);
      for (const piece of pieces) {
        const path = piece.replace(/^@/, "").replace(/^-[A-Za-z](?=[~/])/, "");
        const leads = /^(\/|~|\$HOME\b|\$\{HOME\})/.test(path) || /^[a-zA-Z]:[\\/]/.test(path) || (windows && /^\\|^[a-zA-Z]:/.test(path)) || path.split(/[\\/]/).includes("..");
        if (leads && !isOption(path) && !QUIET_DEVICE.test(path)) found.add(path);
      }
    }
  }
  return [...found];
}

function diffPaths(content: readonly ToolContent[]): string[] {
  return content.flatMap((item) => (item.type === "diff" ? [item.path] : []));
}

/** Everything a tool call says it touches. */
export function pathsOf(call: ToolCall): string[] {
  const told = [...call.locations.map((location) => location.path), ...diffPaths(call.content)];
  return [...told, ...inputPaths(call.rawInput, call.kind === "execute" ? FOLDER_KEY : PATH_KEY)];
}

export async function operationOf(call: ToolCall, boundary: Boundary): Promise<Operation> {
  const command = commandOf(call);
  const named = command === undefined ? [] : commandPaths(command, boundary.roots, isWindowsPath(boundary.cwd));
  const targets = await resolveTargets([...pathsOf(call), ...named], boundary);
  const unsaid = command === undefined && !targets.length && !call.content.length && Object.keys(object(call.rawInput) ?? {}).length > 0;
  return {
    kind: call.kind,
    title: call.title || text(object(call.rawInput)?.description) || command || call.kind,
    ...(command === undefined ? {} : { command }),
    // Of what a command names, only what is outside matters.
    targets: targets.filter((target) => target.outside || !named.includes(target.path)),
    ...(unsaid ? { input: call.rawInput } : {}),
  };
}
