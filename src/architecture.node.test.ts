// The architecture is a requirement that can be checked (SRS §5.5). These
// tests read the source and the documents. If one fails, the code has most
// likely taken a shortcut; if the architecture is what has to change, the
// diagram in SRS.md comes first and docs/architecture.md with it.

import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ASKING, PROFILES } from "./agent-host/profiles";
import { native, program, ROOT, textOf, using, type Source } from "./sources.node";

const SRS = textOf("SRS.md");

/** Every file of the app, by its path in the repository. */
const sources: Source[] = [...program.map(({ name, text }) => ({ name: `src/${name}`, text })), ...native.map(({ name, text }) => ({ name: `src-tauri/src/${name}`, text }))];

// ---- The components ----

/** Where each component is. Imports have no ending. The window's own part on the Rust side belongs to the workbench. */
const COMPONENTS: Readonly<Record<string, RegExp>> = {
  "Workbench interface": /^src\/(workbench\/|splash(\.ts)?$)|^src-tauri\/src\/((appearance|launch|links|menu|pages|quit|splash|workspace_windows)\.rs$|shell_command\/|bin\/twc\.rs$)/,
  "Editor core": /^src\/editor-core\//,
  "Agent host": /^src\/agent-host\//,
  "Extension host": /^src\/extension-host\//,
  "Terminal service": /^src-tauri\/src\/terminal(\.rs$|\/)/,
  "Platform services": /^(src|src-tauri\/src)\/platform\//,
};

/** What belongs to no component, and why. `uses`: whether it may use them. */
const OUTSIDE: readonly { files: RegExp; why: string; uses: boolean }[] = [
  { files: /^src\/base\//, why: "what several components need and none of them owns, such as paths and events", uses: false },
  { files: /^src\/types\//, why: "types of modules from elsewhere", uses: false },
  { files: /^src\/(start|main)(\.tsx?)?$|^src-tauri\/src\/(lib|main)\.rs$/, why: "puts the components together", uses: true },
  { files: /^src\/perf\//, why: "measures the app, and is not in a release", uses: true },
];

const componentsOf = (path: string): string[] => Object.keys(COMPONENTS).filter((name) => COMPONENTS[name]!.test(path));
const outside = (path: string) => OUTSIDE.filter(({ files }) => files.test(path));

// ---- The diagram ----

/** The arrows of a Mermaid diagram between components, by their names. Dotted ones lead out of the app. */
function arrowsIn(document: string): [string, string][] {
  const diagram = /```mermaid\n(flowchart[^]*?)```/.exec(document)?.[1] ?? "";
  const names = new Map([...diagram.matchAll(/\b(\w+)\[([^[\]()]+)\]/g)].map(([, id, name]) => [id!, name!]));
  return [...diagram.matchAll(/^\s*(\w+)(?:\[[^\]]*\])?\s*-->\s*(\w+)/gm)].map(([, from, to]) => [names.get(from!)!, names.get(to!)!]);
}

const arrows = arrowsIn(SRS);

/** A component may use those that its arrows lead to, directly or through others. */
function reachedFrom(component: string): Set<string> {
  const reached = new Set<string>();
  const follow = (from: string) => {
    for (const [start, end] of arrows) {
      if (start !== from || reached.has(end)) continue;
      reached.add(end);
      follow(end);
    }
  };
  follow(component);
  return reached;
}

// ---- What uses what ----

/** The files of the app that a module names, by their paths in the repository, without their endings. */
function usedBy({ name, text }: Source): string[] {
  if (name.endsWith(".rs")) {
    // `t!` is in `platform::l10n`.
    const modules = [...text.matchAll(/^(?!\s*\/\/).*?\bcrate::(\w+)/gm)].map(([, module]) => module!).filter((module) => module !== "t");
    return modules.map((module) => (native.some((file) => file.name === `${module}.rs`) ? `src-tauri/src/${module}.rs` : `src-tauri/src/${module}/`));
  }
  return [...text.matchAll(/(?:\bfrom|\bimport|\bimport\(|\bnew URL\()\s*"(\.[^"]*)"/g)].map(([, target]) => new URL(target!, `file:///${name}`).pathname.slice(1));
}

const isEntry = (path: string) => outside(path).some(({ uses }) => uses);

describe("the six components (ARC-1)", () => {
  it("are those of the SRS", () => {
    const named = /\| ARC-1 \|[^|]*responsibility: ([^.|]+)\./.exec(SRS)![1]!.split(/, | and /);
    expect(Object.keys(COMPONENTS).map((name) => name.toLowerCase())).toEqual(named);
    expect(new Set(arrows.flat())).toEqual(new Set(Object.keys(COMPONENTS)));
  });

  it("have every file, each in one of them", () => {
    expect(sources.length).toBeGreaterThan(400);
    const places = sources.map(({ name }) => ({ name, places: [...componentsOf(name), ...outside(name).map(({ why }) => why)] }));
    expect(places.filter((file) => file.places.length !== 1)).toEqual([]);
    for (const component of Object.keys(COMPONENTS)) expect(sources.some(({ name }) => componentsOf(name)[0] === component), component).toBe(true);
  });
});

describe("dependencies point one way (ARC-2)", () => {
  it("in the diagram, without a circle", () => {
    expect(arrows.length).toBeGreaterThan(5);
    expect(Object.keys(COMPONENTS).filter((component) => reachedFrom(component).has(component))).toEqual([]);
  });

  it("in the code, as in the diagram", () => {
    const wrong = sources.flatMap((file) => {
      if (isEntry(file.name)) return [];
      const [component] = componentsOf(file.name);
      const allowed = component ? new Set([component, ...reachedFrom(component)]) : new Set<string>();
      return usedBy(file)
        .filter((path) => {
          const [used] = componentsOf(path);
          return used ? !allowed.has(used) : isEntry(path);
        })
        .map((path) => `${file.name} -> ${path}`);
    });
    expect(wrong).toEqual([]);
  });

  it("and the test sees what each side uses", () => {
    const uses = (name: string) => usedBy(sources.find((file) => file.name === name)!);
    expect(uses("src/agent-host/review.ts")).toContain("src/editor-core/workspaceEdit");
    expect(uses("src-tauri/src/menu.rs")).toContain("src-tauri/src/platform/");
    expect(uses("src-tauri/src/pages.rs")).toContain("src-tauri/src/terminal.rs");
  });

  it("only the typed client calls the commands of the Rust side", () => {
    expect(using(program, /import [^;]*\binvoke\b[^;]* from "@tauri-apps\/api\/core"/)).toEqual(["platform/ipc.ts"]);
    // Dialogs, menus and the like are for the window, which is the workbench.
    expect(using(program, /from "@tauri-apps\//).filter((name) => !/^(workbench|platform)\/|^start\.ts$/.test(name))).toEqual([]);
  });

  it("the window and the program that runs extensions share only what goes between them", () => {
    const inside = (path: string) => path.startsWith("src/extension-host/node/");
    const shared = /^src\/(extension-host\/(protocol|manifest)|base)\//;
    const wrong = sources.flatMap((file) =>
      usedBy(file)
        .filter((path) => (inside(file.name) ? !inside(path) && !shared.test(path) : inside(path)))
        .map((path) => `${file.name} -> ${path}`),
    );
    expect(wrong).toEqual([]);
  });
});

/** The names that a file imports from the typed client. */
const fromIpc = (text: string): string[] => [...text.matchAll(/import \{([^}]*)\} from "[^"]*platform\/ipc"/g)].flatMap(([, names]) => names!.split(",").map((name) => name.trim().split(" as ")[0]!));

/** Code alone. A "//" in an address stays, as it has no space before it. */
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");

describe("one way in for each kind of add-on (ARC-3)", () => {
  it("only the protocol folder knows the wire format (ACP-4)", () => {
    expect(using(program, /@agentclientprotocol\/sdk/).filter((name) => !name.startsWith("agent-host/protocol/"))).toEqual([]);
  });

  it("one place starts agents, and one the program that runs extensions (ACP-1)", () => {
    const starting = (command: string) => program.filter(({ name, text }) => name !== "platform/ipc.ts" && fromIpc(text).includes(command)).map(({ name }) => name);
    expect(starting("agentStart")).toEqual(["agent-host/agentProcess.ts"]);
    expect(starting("extensionHostStart")).toEqual(["workbench/extensions/host/hostService.ts"]);
  });

  it("what differs between agents is data: no code names a vendor", () => {
    const NAMES = /claude|gemini|gpt|grok|codex|antigravity|anthropic|openai|copilot/i;
    /** Lines that are no code for a vendor. */
    const ALLOWED = [
      "agent-host/profiles.ts: ", // the data
      'workbench/agents/chatCommands.ts: command("workbench.panel.chat.view.copilot.focus"', // what VS Code calls the command; extensions run it
    ];
    const named = [...program, ...native].flatMap(({ name, text }) => withoutComments(text).split("\n").filter((line) => NAMES.test(line)).map((line) => `${name}: ${line.trim()}`));
    expect(named.filter((line) => !ALLOWED.some((one) => line.startsWith(one)))).toEqual([]);
    // Each agent that is offered is one that the profiles know how to have ask.
    expect(PROFILES.flatMap(({ agents }) => agents).filter((id) => !ASKING[id])).toEqual([]);
  });
});

describe("one way to change files (ARC-4)", () => {
  const WRITERS = new Set(["writeFile", "writeTextFile", "deletePath", "rename", "copy", "mkdir"]);
  /** Who else may write, delete or move, and what. Agents are not among them, and neither are the edits of extensions. */
  const ALLOWED: Readonly<Record<string, string>> = {
    "editor-core/resources.ts": "this is the way",
    "workbench/files/fileOperations.ts": "folders, and copies of files that are not read",
    "workbench/scm/scmContribution.tsx": "untracked files go to the trash when the user discards them",
    "workbench/extensions/host/customEditors.tsx": "Save As of a file that an extension only shows, such as a picture: it is copied",
    "workbench/extensions/host/files.ts": "what an extension puts into the trash with workspace.fs, where no text is changed",
    // Files of the app, which nobody edits while it writes them.
    "workbench/accounts/access.ts": "accounts.json",
    "workbench/config/configuration.ts": "settings files before there are editors",
    "workbench/extensions/host/surroundings.ts": "machine-id",
    "workbench/preferences/preferencesContribution.tsx": "settings files that are made, and their folder",
    "workbench/window/workspaceCommands.ts": "workspace files that are made or replaced",
    "workbench/workspace.ts": "the workspace file of the window",
    "perf/access.ts": "what it measured",
    "perf/agents.ts": "the file that agents are asked to change, as it is before",
    "perf/crash.ts": "what it measured",
    "perf/measure.ts": "what it measured",
  };

  it("goes through the editor core, also for agents and extensions", () => {
    const writers = program.filter(({ text }) => fromIpc(text).some((name) => WRITERS.has(name))).map(({ name }) => name);
    expect(writers.sort()).toEqual(Object.keys(ALLOWED).sort());
    expect(program.filter(({ text }) => /import \* as \w+ from "[^"]*platform\/ipc"/.test(text)).map(({ name }) => name)).toEqual([]);
  });

  it("and so do the edits of a text, except where somebody types into it", () => {
    expect(using(program, /\.pushEditOperations\(/).filter((name) => !name.startsWith("editor-core/"))).toEqual([
      "workbench/notebook/notebookFind.ts", // in cells, which are no files
      "workbench/notebook/notebookModel.ts",
      "workbench/vim/controller.ts", // keys
    ]);
    // Anywhere else, undoing could garble the text (`changeLineEnds`).
    expect(using(program, /\.pushEOL\(/)).toEqual(["editor-core/textEdits.ts", "editor-core/textFile.ts"]);
    // Agents and extensions have the same two.
    for (const name of ["agent-host/session.ts", "agent-host/review.ts", "workbench/extensions/host/edits.ts"]) expect(using(program, /from "[^"]*editor-core\/workspaceEdit"/)).toContain(name);
  });
});

describe("one session model with two views (ARC-5)", () => {
  it("only the agent host makes sessions", () => {
    expect(using(program, /new AgentSession\(/)).toEqual(["agent-host/agentHost.ts"]);
  });

  it("the Agents view and the lanes of the Harness draw the same thread", () => {
    expect(using(program, /<ThreadBody /)).toEqual(["workbench/agents/AgentsView.tsx", "workbench/agents/harness/LaneView.tsx"]);
    // Neither has a part of a thread beside it.
    for (const part of ["PlanView", "PlaceChoice", "TranscriptView", "ProblemView", "PermissionCard", "WaitView", "AnswerBar", "ChangesBar", "QueueView"]) {
      expect(using(program, new RegExp(`<${part}\\s`)), part).toEqual(["workbench/agents/ThreadBody.tsx"]);
    }
  });
});

describe("settings and state are in documented files that people can read (ARC-6)", () => {
  it("nothing is kept in the web view, where nobody would find it", () => {
    expect(using(program.map(({ name, text }) => ({ name, text: withoutComments(text) })), /\b(localStorage|sessionStorage|indexedDB)\b|document\.cookie/)).toEqual([]);
  });

  const section = (heading: string) => textOf("README.md").split(`\n## ${heading}\n`)[1]!.split("\n## ")[0]!;
  const documented = section("Where Twominal Code keeps its files");

  it("every file and folder in the data folder is in README.md", () => {
    const names = new Set<string>();
    for (const { text } of native) {
      const constants = new Map([...text.matchAll(/const (\w+): &str = "([^"]+)";/g)].map(([, name, value]) => [name!, value!]));
      for (const [, literal, constant] of text.matchAll(/\bdata_dir\s*\.join\((?:"([^"]+)"|(\w+))\)/g)) names.add(literal ?? constants.get(constant!) ?? `${constant}?`);
    }
    for (const { name: file, text } of program) {
      // The extension host's `folder` is the data folder, or the workspace's in it. Elsewhere it is the user's.
      const within = file === "extension-host/node/context.ts" ? "data|folder" : "dataDir|paths\\.data";
      const constants = new Map([...text.matchAll(/const (\w+) = "([^"]+)";/g)].map(([, name, value]) => [name!, value!]));
      for (const [, literal, constant] of text.matchAll(new RegExp(`(?<!\\.)\\bjoin\\((?:[\\w.]+\\.)?(?:${within}), (?:"([^"]+)"|([A-Z_]+))`, "g"))) names.add(literal ?? constants.get(constant!) ?? `${constant}?`);
    }
    // It finds them, on both sides and in the extension host.
    for (const known of ["state.json", "trust.json", "shell", "machine-id", "extension-state", "Workspaces"]) expect([...names]).toContain(known);
    expect([...names].filter((name) => !new RegExp(`\`(workspaceStorage/<id>/)?${name.replace(/\./g, "\\.")}[/\`]`).test(documented))).toEqual([]);
  });

  it("and so is all that state.json has", () => {
    const keys = [...textOf("src/workbench/session/appState.ts").matchAll(/^ {2}\| "(\w+)"/gm)].map(([, key]) => key!);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => !documented.includes(`\`${key}\``))).toEqual([]);
  });

  it("names on the disk are the same in every language, and on both sides", () => {
    expect(using(program, /(?<!\.)\bjoin\((?:[^()\n]|\([^()\n]*\))*(?:,\s*|\$\{)t\(/)).toEqual([]);
    const name = (text: string) => /UNTITLED_WORKSPACES(?:: &str)? = "([^"]+)"/.exec(text)?.[1];
    expect(name(textOf("src/workbench/window/workspaceCommands.ts"))).toBe("Workspaces");
    expect(name(textOf("src-tauri/src/workspace_windows.rs"))).toBe("Workspaces");
  });
});

describe("the overview (ARC-7)", () => {
  const overview = textOf("docs/architecture.md");

  it("is one page", () => {
    expect(overview.trimEnd().split("\n").length).toBeLessThanOrEqual(60);
    expect(overview.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(600);
  });

  it("shows what the SRS and the code have", () => {
    expect(arrowsIn(overview)).toEqual(arrowsIn(SRS));
    const rows = [...overview.matchAll(/^\| ([A-Z][\w ]+) \| [^|]+ \| ([^|]+) \|/gm)].filter(([, name]) => name !== "Component");
    expect(rows.map(([, name]) => name)).toEqual(Object.keys(COMPONENTS));
    // Where each is: the first place that the row names.
    for (const [, name, places] of rows) expect(sources.some((file) => file.name.startsWith(/`([^`]+)`/.exec(places!)![1]!) && COMPONENTS[name!]!.test(file.name)), name).toBe(true);
  });

  it("names only what is there", () => {
    const paths = [...overview.matchAll(/`((?:src|src-tauri|docs)\/[^`]*)`/g)].map(([, path]) => path!);
    expect(paths.length).toBeGreaterThan(10);
    expect(paths.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
  });

  it("was looked at for this version", () => {
    // Read the page again before you change the number in it.
    expect(/Checked for version ([\d.]+\d)\./.exec(overview)?.[1]).toBe((JSON.parse(textOf("package.json")) as { version: string }).version);
  });
});

describe("the documents", () => {
  const documents = ["README.md", "SRS.md", ...readdirSync(join(ROOT, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`)];
  /** As GitHub names the headings. */
  const headings = (document: string) => [...textOf(document).matchAll(/^#+ (.+)$/gm)].map(([, text]) => text!.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/ /g, "-"));

  it("link only to what is there", () => {
    const broken = documents.flatMap((document) =>
      [...textOf(document).matchAll(/\]\((?!https?:|mailto:)([^)#\s]*)(?:#([^)\s]+))?\)/g)].flatMap(([link, path, heading]) => {
        const target = path ? join(dirname(document), path) : document;
        return existsSync(join(ROOT, target)) && (!heading || !target.endsWith(".md") || headings(target).includes(heading)) ? [] : [`${document}: ${link}`];
      }),
    );
    expect(broken).toEqual([]);
  });

  it("are all reached from the overview", () => {
    const text = textOf("docs/architecture.md");
    expect(documents.filter((name) => name.startsWith("docs/") && name !== "docs/architecture.md" && !text.includes(`](${name.slice(5)})`))).toEqual([]);
  });
});
