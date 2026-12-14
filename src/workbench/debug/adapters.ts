// The debug adapter registry (SRS WB-13, EXT-5). Entries have the shape of
// VS Code's `contributes.debuggers`: those of extensions, the built-in ones
// whose adapter is on this machine (lldb-dap, debugpy, Delve), and what
// `twominal.debug.adapters` adds.

import { computed, signal } from "@preact/signals";
import { isMac, isWindows } from "../../base/os";
import { toDisposable, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { debugFindAdapter, type AdapterLaunch } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import { holds } from "../menus";
import type { LaunchConfig } from "./launchConfig";

/** A configuration to begin with. Its texts have tab stops, as snippets do. */
export interface ConfigurationSnippet {
  label: string;
  description?: string;
  body: unknown;
}

export interface Debugger {
  /** The `type` launch configurations use. */
  type: string;
  /** Other types that mean this debugger. */
  aliases?: string[];
  label: string;
  /** Languages it debugs, for choosing one for the active file. */
  languages: string[];
  /** How to start the adapter. None: its extension knows. */
  launch?: AdapterLaunch;
  /** The extension that it is from. */
  extension?: string;
  /** It is there only while this holds. */
  when?: string;
  /** It is in no list while this holds, but its configurations work. */
  hiddenWhen?: string;
  /** Why not to use it any more. */
  deprecated?: string;
  /** A configuration that debugs the active file, when one can be made. */
  initialConfiguration?: () => LaunchConfig;
  /** Starter configurations for a new launch.json. */
  configurations?: LaunchConfig[];
  snippets?: ConfigurationSnippet[];
  /** JSON schemas of what its configurations can have, by their `request`. */
  attributes?: Readonly<Record<string, object>>;
  /** Commands that its configurations name as `${command:name}`. */
  variables?: Readonly<Record<string, string>>;
  /** Its extension makes configurations for the workspace as it is now. */
  dynamic?: boolean;
}

/** Types whose extension is known by name, for the message when it is missing. */
const EXTENSION_TYPES: Record<string, string> = {
  node: t("JavaScript Debugger"),
  "pwa-node": t("JavaScript Debugger"),
  chrome: t("JavaScript Debugger"),
  "pwa-chrome": t("JavaScript Debugger"),
  msedge: t("JavaScript Debugger"),
  "pwa-msedge": t("JavaScript Debugger"),
  "node-terminal": t("JavaScript Debugger"),
  extensionHost: t("JavaScript Debugger"),
  lldb: "CodeLLDB",
  java: t("Debugger for Java"),
  php: t("PHP Debug"),
  dart: "Dart",
};
/** Those whose debugger may only be used in Microsoft's own products. */
const MICROSOFT_TYPES: Record<string, string> = { cppdbg: "C/C++", cppvsdbg: "C/C++", coreclr: "C#", clr: "C#" };

interface Builtin {
  name: "lldb-dap" | "debugpy" | "dlv";
  make(command: string, args: string[]): Debugger;
}

const BUILTINS: Builtin[] = [
  {
    name: "lldb-dap",
    make: (command, args) => ({
      type: "lldb-dap",
      aliases: ["lldb-vscode"],
      label: t("LLDB DAP"),
      languages: ["c", "cpp", "objective-c", "objective-cpp", "rust", "swift"],
      launch: { kind: "executable", command, args },
      configurations: [
        { type: "lldb-dap", request: "launch", name: t("Launch"), program: "${workspaceFolder}/<your program>", args: [], cwd: "${workspaceFolder}" },
        { type: "lldb-dap", request: "attach", name: t("Attach"), pid: "${command:pickMyProcess}" },
      ],
    }),
  },
  {
    name: "debugpy",
    make: (command, args) => ({
      type: "debugpy",
      aliases: ["python"],
      label: t("Python Debugger"),
      languages: ["python"],
      launch: { kind: "executable", command, args },
      initialConfiguration: () => ({ type: "debugpy", request: "launch", name: t("Python Debugger: Current File"), program: "${file}", console: "integratedTerminal" }),
      configurations: [
        { type: "debugpy", request: "launch", name: t("Python Debugger: Current File"), program: "${file}", console: "integratedTerminal" },
        { type: "debugpy", request: "attach", name: t("Python Debugger: Remote Attach"), connect: { host: "localhost", port: 5678 }, pathMappings: [{ localRoot: "${workspaceFolder}", remoteRoot: "." }] },
      ],
    }),
  },
  {
    name: "dlv",
    make: (command, args) => ({
      type: "go",
      label: t("Go (Delve)"),
      languages: ["go"],
      launch: { kind: "executableServer", command, args },
      initialConfiguration: () => ({ type: "go", request: "launch", name: t("Launch Package"), mode: "auto", program: "${fileDirname}" }),
      configurations: [{ type: "go", request: "launch", name: t("Launch Package"), mode: "auto", program: "${fileDirname}" }],
    }),
  },
];

interface AdapterSetting {
  label?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** Connect to an adapter already listening here. */
  port?: number;
  host?: string;
  /** The command listens on the port that replaces `{port}` in its args. */
  server?: boolean;
  languages?: string[];
}

const found = signal<Debugger[]>([]);
const contributed = signal<readonly Debugger[]>([]);
/** Adds a debugger that an extension has. */
export function contributeDebugger(one: Debugger): Disposable {
  contributed.value = [...contributed.peek(), one];
  return toDisposable(() => (contributed.value = contributed.peek().filter((other) => other !== one)));
}
const settingsVersion = signal(0);

const breakpointLanguages = signal<readonly string[]>([]);
/** A language that breakpoints can be set in, whichever debugger uses them: an entry of `contributes.breakpoints`. */
export function contributeBreakpoints(language: string): Disposable {
  breakpointLanguages.value = [...breakpointLanguages.peek(), language];
  return toDisposable(() => {
    const rest = [...breakpointLanguages.peek()];
    rest.splice(rest.indexOf(language), 1);
    breakpointLanguages.value = rest;
  });
}

/** Whether something can stop at breakpoints in files of this language. Extensions name theirs apart from their debuggers. */
export const canDebugLanguage = (language: string): boolean => breakpointLanguages.value.includes(language) || debuggers.value.some((d) => !d.extension && (d.languages.length === 0 || d.languages.includes(language)));

function fromSettings(): Debugger[] {
  void settingsVersion.value;
  const adapters = settingValue<Record<string, AdapterSetting>>("twominal.debug.adapters", {}) ?? {};
  const out: Debugger[] = [];
  for (const [type, entry] of Object.entries(adapters)) {
    if (!entry || typeof entry !== "object") continue;
    let launch: AdapterLaunch | undefined;
    if (typeof entry.port === "number" && !entry.command) launch = { kind: "server", host: entry.host, port: entry.port };
    else if (typeof entry.command === "string" && entry.command) {
      launch = { kind: entry.server ? "executableServer" : "executable", command: entry.command, args: Array.isArray(entry.args) ? entry.args.map(String) : [], env: entry.env };
    }
    if (!launch) continue;
    out.push({ type, label: entry.label ?? type, languages: Array.isArray(entry.languages) ? entry.languages : [], launch, configurations: [{ type, request: "launch", name: t("Launch {0}", entry.label ?? type) }] });
  }
  return out;
}

/** Every debugger: settings first (they may replace a built-in), then contributed, then built-in. */
export const debuggers = computed<Debugger[]>(() => {
  const seen = new Set<string>();
  const out: Debugger[] = [];
  for (const d of [...fromSettings(), ...contributed.value, ...found.value]) {
    if (seen.has(d.type)) continue;
    seen.add(d.type);
    out.push(d);
  }
  return out;
});

/** Those to choose from. */
export const offeredDebuggers = (): Debugger[] => debuggers.peek().filter((d) => holds(d.when) && !(d.hiddenWhen && holds(d.hiddenWhen)) && !d.deprecated);

export function debuggerFor(type: string): Debugger | undefined {
  const usable = debuggers.value.filter((d) => holds(d.when));
  return usable.find((d) => d.type === type) ?? usable.find((d) => d.aliases?.includes(type));
}

/** Why there is no debugger for `type`, in VS Code's words, with what we know, and what to search for. */
export function unsupportedType(type: string): { message: string; search?: string } {
  const base = t("Configured debug type '{0}' is not supported.", type);
  const extension = EXTENSION_TYPES[type];
  if (extension) return { message: `${base} ${t("It needs the {0} extension.", extension)}`, search: extension };
  const microsoft = MICROSOFT_TYPES[type];
  if (microsoft) return { message: [base, t("It comes from the {0} extension, whose license allows it only in Microsoft's own products.", microsoft), ...(microsoft === "C/C++" ? [t("lldb-dap and CodeLLDB debug the same programs.")] : [])].join(" ") };
  if (type === "lldb-dap" || type === "lldb-vscode") return { message: `${base} ${isMac() ? t("lldb-dap was not found: install Xcode or the Command Line Tools, or LLVM, or put lldb-dap on your PATH.") : t("lldb-dap was not found: install LLVM, or put lldb-dap on your PATH.")}` };
  if (type === "debugpy" || type === "python") return { message: `${base} ${t("debugpy was not found: install the Python Debugger extension, or run `{0} -m pip install debugpy`.", isWindows() ? "py" : "python3")}`, search: t("Python Debugger") };
  if (type === "go") return { message: `${base} ${t("Delve was not found: install the Go extension, or run `go install github.com/go-delve/delve/cmd/dlv@latest`.")}`, search: "Go" };
  return { message: `${base} ${t('Install an extension for it, or add its adapter to the "twominal.debug.adapters" setting.')}`, search: type };
}

/** Looks for the built-in adapters on this machine (once; again on request). */
export async function findDebuggers(): Promise<void> {
  const results = await Promise.all(BUILTINS.map(async (b) => ({ b, adapter: await debugFindAdapter(b.name).catch(() => null) })));
  found.value = results.filter((r) => r.adapter).map(({ b, adapter }) => b.make(adapter!.command, adapter!.args));
}

export function adapterSettingsChanged(): void {
  settingsVersion.value++;
}
