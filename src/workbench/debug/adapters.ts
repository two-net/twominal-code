// The debug adapter registry (SRS WB-13). Entries have the shape of VS Code's
// `contributes.debuggers`, so the extension host can add its debuggers here
// later. Until then the built-in entries are offered when their adapter is
// on this machine (lldb-dap, debugpy, Delve), and `twominal.debug.adapters`
// adds more.

import { computed, signal } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";
import { debugFindAdapter, type AdapterLaunch } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import type { LaunchConfig } from "./launchConfig";

export interface Debugger {
  /** The `type` launch configurations use. */
  type: string;
  /** Other types that mean this debugger. */
  aliases?: string[];
  label: string;
  /** Languages it debugs, for choosing one for the active file. */
  languages: string[];
  /** How to start the adapter. */
  launch: AdapterLaunch;
  /** A configuration that debugs the active file, when one can be made. */
  initialConfiguration?: () => LaunchConfig;
  /** Starter configurations for a new launch.json. */
  configurationSnippets: LaunchConfig[];
}

/** Types that come from extensions Twominal Code cannot run yet: their names, for the message. */
const EXTENSION_TYPES: Record<string, string> = {
  node: "JavaScript Debugger",
  "pwa-node": "JavaScript Debugger",
  chrome: "JavaScript Debugger",
  "pwa-chrome": "JavaScript Debugger",
  msedge: "JavaScript Debugger",
  "pwa-msedge": "JavaScript Debugger",
  "node-terminal": "JavaScript Debugger",
  "extensionHost": "JavaScript Debugger",
  cppdbg: "C/C++",
  cppvsdbg: "C/C++",
  lldb: "CodeLLDB",
  coreclr: "C#",
  java: "Debugger for Java",
  php: "PHP Debug",
  "dart": "Dart",
};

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
      label: "LLDB DAP",
      languages: ["c", "cpp", "objective-c", "objective-cpp", "rust", "swift"],
      launch: { kind: "executable", command, args },
      configurationSnippets: [
        { type: "lldb-dap", request: "launch", name: "Launch", program: "${workspaceFolder}/<your program>", args: [], cwd: "${workspaceFolder}" },
        { type: "lldb-dap", request: "attach", name: "Attach", pid: "${command:pickMyProcess}" },
      ],
    }),
  },
  {
    name: "debugpy",
    make: (command, args) => ({
      type: "debugpy",
      aliases: ["python"],
      label: "Python Debugger",
      languages: ["python"],
      launch: { kind: "executable", command, args },
      initialConfiguration: () => ({ type: "debugpy", request: "launch", name: "Python Debugger: Current File", program: "${file}", console: "integratedTerminal" }),
      configurationSnippets: [
        { type: "debugpy", request: "launch", name: "Python Debugger: Current File", program: "${file}", console: "integratedTerminal" },
        { type: "debugpy", request: "attach", name: "Python Debugger: Remote Attach", connect: { host: "localhost", port: 5678 }, pathMappings: [{ localRoot: "${workspaceFolder}", remoteRoot: "." }] },
      ],
    }),
  },
  {
    name: "dlv",
    make: (command, args) => ({
      type: "go",
      label: "Go (Delve)",
      languages: ["go"],
      launch: { kind: "executableServer", command, args },
      initialConfiguration: () => ({ type: "go", request: "launch", name: "Launch Package", mode: "auto", program: "${fileDirname}" }),
      configurationSnippets: [{ type: "go", request: "launch", name: "Launch Package", mode: "auto", program: "${fileDirname}" }],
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
/** Debuggers the extension host adds (none until #11). */
export const contributedDebuggers = signal<Debugger[]>([]);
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

/** Whether something can stop at breakpoints in files of this language. */
export const canDebugLanguage = (language: string): boolean => breakpointLanguages.value.includes(language) || debuggers.value.some((d) => d.languages.length === 0 || d.languages.includes(language));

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
    out.push({ type, label: entry.label ?? type, languages: Array.isArray(entry.languages) ? entry.languages : [], launch, configurationSnippets: [{ type, request: "launch", name: `Launch ${entry.label ?? type}` }] });
  }
  return out;
}

/** Every debugger: settings first (they may replace a built-in), then contributed, then built-in. */
export const debuggers = computed<Debugger[]>(() => {
  const seen = new Set<string>();
  const out: Debugger[] = [];
  for (const d of [...fromSettings(), ...contributedDebuggers.value, ...found.value]) {
    if (seen.has(d.type)) continue;
    seen.add(d.type);
    out.push(d);
  }
  return out;
});

export function debuggerFor(type: string): Debugger | undefined {
  return debuggers.value.find((d) => d.type === type || d.aliases?.includes(type));
}

/** Why there is no debugger for `type`, in VS Code's words, with what we know. */
export function unsupportedType(type: string): string {
  const extension = EXTENSION_TYPES[type];
  const base = `Configured debug type '${type}' is not supported.`;
  if (extension) return `${base} It comes from the ${extension} extension, which Twominal Code cannot run yet.`;
  if (type === "lldb-dap" || type === "lldb-vscode") return `${base} lldb-dap was not found: install Xcode or the Command Line Tools, or LLVM, or put lldb-dap on your PATH.`;
  if (type === "debugpy" || type === "python") return `${base} debugpy was not found: run \`python3 -m pip install debugpy\`.`;
  if (type === "go") return `${base} Delve was not found: run \`go install github.com/go-delve/delve/cmd/dlv@latest\`.`;
  return `${base} Add its adapter to the "twominal.debug.adapters" setting.`;
}

/** Looks for the built-in adapters on this machine (once; again on request). */
export async function findDebuggers(): Promise<void> {
  const results = await Promise.all(BUILTINS.map(async (b) => ({ b, adapter: await debugFindAdapter(b.name).catch(() => null) })));
  found.value = results.filter((r) => r.adapter).map(({ b, adapter }) => b.make(adapter!.command, adapter!.args));
}

export function adapterSettingsChanged(): void {
  settingsVersion.value++;
}
