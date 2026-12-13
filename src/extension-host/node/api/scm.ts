// The `scm` namespace (SRS EXT-6): an extension has changes in groups, a
// message to write, and knows what a file was before. The window shows it
// next to Git. What VS Code's Git extension has is not shown: the app has its
// own view of that. The extension is there for others, which use its API.

import type * as vscode from "vscode";
import { SCM, GIT, type CommandData, type GitRepositoryData, type HostScm, type ScmChangeData, type WindowScm } from "../../protocol/scm";
import { asUri, fromIcon, tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Api, Host } from "../host";
import { registerReference } from "../references";
import { ThemeIcon, Uri } from "./basics";
import type { Commands } from "./commands";
import { EventEmitter } from "./events";
import { extend, observed, soon } from "./observed";

type State = vscode.SourceControlResourceState;

interface Group {
  readonly handle: number;
  readonly object: vscode.SourceControlResourceGroup;
  /** The changes by their numbers, and those before: the user may have clicked just when they changed. */
  lists: { first: number; states: readonly State[] }[];
}

interface Source {
  /** The app shows this repository itself. */
  readonly own: boolean;
  readonly handle: number;
  readonly extension: Extension;
  readonly object: vscode.SourceControl;
  readonly groups: Map<number, Group>;
  onInput(text: string): void;
  onSelected(selected: boolean): void;
}

const commandData = ({ title, tooltip }: vscode.Command): CommandData => ({ title: String(title ?? ""), tooltip });
const stateOf = ({ lists }: Group, change: number): State | undefined => lists.map(({ first, states }) => states[change - first]).find((state) => state !== undefined);

export class Scm {
  private readonly sources = new Map<number, Source>();
  /** The input box of the last source control of each extension. */
  private readonly lastInput = new WeakMap<Extension, vscode.SourceControlInputBox>();
  private nextId = 0;
  /** What the app's own view shows. */
  private repositories: readonly GitRepositoryData[] = [];
  /** What the window hears of a source control that is not shown: only the message. */
  private readonly quiet: WindowScm = {
    onSource: () => undefined,
    onInput: (handle, text) => {
      const root = this.sources.get(handle)?.object.rootUri?.fsPath;
      if (root !== undefined) this.host.window.scm.onGitMessage(root, text);
    },
    onGroups: () => undefined,
    onChanges: () => undefined,
    onGone: () => undefined,
    onGitMessage: () => undefined,
  };

  constructor(
    private readonly host: Host,
    private readonly commands: Commands,
  ) {
    registerReference(SCM.source, (data) => this.sources.get(data as number)?.object);
    registerReference(SCM.group, (data) => {
      const [source, group] = data as [number, number];
      return this.sources.get(source)?.groups.get(group)?.object;
    });
    registerReference(SCM.change, (data) => {
      const [source, group, change] = data as [number, number, number];
      const found = this.sources.get(source)?.groups.get(group);
      return found && stateOf(found, change);
    });
    // The window's Git. If an extension has the same repository as "git", its objects are what others expect.
    registerReference(GIT.source, (data) => this.gitSource(data as string));
    registerReference(GIT.group, (data) => this.gitGroup(...(data as [string, string, string])));
    registerReference(GIT.change, (data) => {
      const [root, id, path] = data as [string, string, string];
      return this.findGit(root)?.group(id)?.resourceStates.find(({ resourceUri }) => resourceUri.fsPath === path) ?? { resourceUri: Uri.file(path) };
    });
  }

  private findGit(root: string) {
    const source = [...this.sources.values()].find(({ object }) => object.id === "git" && object.rootUri?.fsPath === root);
    return source && { object: source.object, group: (id: string) => [...source.groups.values()].find(({ object }) => object.id === id)?.object };
  }
  private gitSource(root: string): Partial<vscode.SourceControl> {
    return this.findGit(root)?.object ?? { id: "git", label: "Git", rootUri: Uri.file(root) };
  }
  private gitGroup(root: string, id: string, label: string): Partial<vscode.SourceControlResourceGroup> {
    return this.findGit(root)?.group(id) ?? { id, label, resourceStates: [] };
  }

  readonly service: HostScm = {
    onGit: (repositories) => {
      this.repositories = repositories;
      for (const { own, object, onInput, onSelected } of this.sources.values()) {
        const shown = own && repositories.find(({ root }) => root === object.rootUri?.fsPath);
        if (shown) onInput(shown.message);
        if (own) onSelected(!!shown && shown.selected);
      }
    },
    onInput: (source, text) => this.sources.get(source)?.onInput(text),
    accept: async (source) => {
      const found = this.sources.get(source);
      await this.runCommand(found, found?.object.acceptInputCommand);
    },
    runStatus: async (source, index) => {
      const found = this.sources.get(source);
      await this.runCommand(found, found?.object.statusBarCommands?.[index]);
    },
    open: async (source, group, change) => {
      const found = this.sources.get(source);
      const within = found?.groups.get(group);
      const state = within && stateOf(within, change);
      if (state) await this.runCommand(found, state.command ?? { command: "vscode.open", title: "Open", arguments: [state.resourceUri] });
    },
    original: async (source, uri, token) => {
      const found = this.sources.get(source);
      const provider = found?.object.quickDiffProvider;
      if (!provider?.provideOriginalResource) return undefined;
      return (await found!.extension.run(() => provider.provideOriginalResource!(uri as vscode.Uri, tokenFor(token)))) ?? undefined;
    },
  };

  private async runCommand(source: Source | undefined, command: vscode.Command | undefined): Promise<void> {
    if (source && command) await this.commands.execute(source.extension, command.command, command.arguments ?? []);
  }

  private create(extension: Extension, id: string, label: string, rootUri?: vscode.Uri): vscode.SourceControl {
    const own = extension.data.builtin && id === "git";
    const scm = own ? this.quiet : this.host.window.scm;
    const shown = own ? this.repositories.find(({ root }) => root === rootUri?.fsPath) : undefined;
    const handle = ++this.nextId;
    const groups = new Map<number, Group>();
    let gone = false;
    /** Tells the window once the code that runs now is done, and not after the end. */
    const later = (what: () => void) => soon(() => !gone && what());

    let text = shown?.message ?? "";
    const sendInput = later(() => scm.onInput(handle, text));
    const inputFields = { placeholder: "", enabled: true, visible: true };
    const fields = {
      count: undefined as number | undefined,
      quickDiffProvider: undefined as vscode.QuickDiffProvider | undefined,
      commitTemplate: undefined as string | undefined,
      acceptInputCommand: undefined as vscode.Command | undefined,
      statusBarCommands: undefined as vscode.Command[] | undefined,
    };
    const send = later(() => {
      const { count, quickDiffProvider, commitTemplate, acceptInputCommand, statusBarCommands } = fields;
      scm.onSource(handle, {
        extension: extension.id,
        id,
        label,
        root: rootUri,
        count,
        quickDiff: !!quickDiffProvider,
        commitTemplate,
        accept: acceptInputCommand && commandData(acceptInputCommand),
        status: (statusBarCommands ?? []).map(commandData),
        input: { placeholder: String(inputFields.placeholder ?? ""), enabled: inputFields.enabled !== false, visible: inputFields.visible !== false },
      });
    });
    const inputBox = extend(observed(inputFields, send), {
      get value() {
        return text;
      },
      set value(value: string) {
        text = String(value ?? "");
        sendInput();
      },
    });
    const sendGroups = later(() => scm.onGroups(handle, [...groups.values()].map(({ handle: group, object }) => ({ handle: group, id: object.id, label: object.label, hideWhenEmpty: !!object.hideWhenEmpty, context: object.contextValue }))));

    const object: vscode.SourceControl = extend(observed(fields, send), {
      id,
      label,
      rootUri,
      inputBox,
      createResourceGroup: (groupId: string, groupLabel: string) => {
        const group = this.createGroup(extension, scm, handle, groupId, groupLabel, later, sendGroups, () => {
          if (groups.delete(group.handle)) sendGroups();
        });
        groups.set(group.handle, group);
        sendGroups();
        return group.object;
      },
      dispose: () => {
        if (gone) return;
        gone = true;
        this.sources.delete(handle);
        scm.onGone(handle);
      },
    });
    let selected = !!shown?.selected;
    const selection = new EventEmitter<boolean>();
    // API that is not stable yet, and which nobody else gets to see.
    if (own) Object.defineProperties(object, { selected: { get: () => selected }, onDidChangeSelection: { value: selection.event }, onDidDisposeParent: { value: new EventEmitter<void>().event } });
    const onSelected = (value: boolean) => {
      if (selected === value) return;
      selected = value;
      selection.fire(value);
    };
    this.sources.set(handle, { own, handle, extension, object, groups, onInput: (value) => (text = value), onSelected });
    this.lastInput.set(extension, inputBox);
    send();
    return object;
  }

  private createGroup(extension: Extension, scm: WindowScm, source: number, id: string, label: string, later: (what: () => void) => () => void, sendGroup: () => void, dispose: () => void): Group {
    const handle = ++this.nextId;
    let last = 0;
    let states: readonly State[] = [];
    let disposed = false;
    const sendChanges = later(() => {
      if (disposed) return;
      const first = last + 1;
      last += states.length;
      group.lists = [{ first, states }, ...group.lists.slice(0, 1)];
      if (scm !== this.quiet) scm.onChanges(source, handle, first, states.map((state) => this.changeData(extension, state)));
    });
    const object = extend(observed({ label, hideWhenEmpty: undefined as boolean | undefined, contextValue: undefined as string | undefined }, sendGroup), {
      id,
      get resourceStates() {
        return [...states];
      },
      set resourceStates(value: State[]) {
        states = (value ?? []).filter((state) => state?.resourceUri);
        sendChanges();
      },
      dispose: () => {
        disposed = true;
        dispose();
      },
    });
    const group: Group = { handle, object, lists: [] };
    return group;
  }

  private changeData(extension: Extension, { resourceUri, decorations, contextValue }: State): ScmChangeData {
    const { strikeThrough, faded, tooltip, light, dark, iconPath } = decorations ?? {};
    const pair = [light?.iconPath ?? iconPath ?? dark?.iconPath, dark?.iconPath ?? iconPath ?? light?.iconPath];
    // A codicon has its colour from the theme, so one does for both.
    const icon = pair.find((one) => one instanceof ThemeIcon) ?? (pair[0] && { light: pair[0], dark: pair[1] });
    return { uri: asUri(resourceUri, "resourceUri"), icon: fromIcon(extension, icon), tooltip, strikethrough: strikeThrough, faded, context: contextValue };
  }

  api(extension: Extension): Api["scm"] {
    const { lastInput } = this;
    const none: vscode.SourceControlInputBox = { value: "", placeholder: "", enabled: true, visible: true };
    return {
      get inputBox() {
        return lastInput.get(extension) ?? none;
      },
      createSourceControl: (id, label, rootUri) => this.create(extension, String(id), String(label), rootUri),
    };
  }
}
