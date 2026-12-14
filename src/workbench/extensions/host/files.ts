// Files between the window and the extension host (SRS EXT-6): what changes
// on the disk, finding files by name, the file systems of extensions, and
// the marks that they put beside names.

import { t } from "../../../base/l10n";
import { monaco } from "../../../editor-core/monaco";
import { resources, type FileTree, type Store, type Version } from "../../../editor-core/resources";
import { matchGlob } from "../../../base/glob";
import { relative } from "../../../base/paths";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { FileDecorationData, PatternData, UriLike, WindowServices } from "../../../extension-host/protocol/services";
import { deletePath, errorMessage, findFiles, watch, type ExcludeSpec, type FileChange } from "../../../platform/ipc";
import { settingValue } from "../../config/settingValue";
import { decorationsChanged, registerDecorationProvider, type FileDecoration } from "../../decorations/decorations";
import { registerFileOperationParticipant } from "../../files/fileOperations";
import { onDidChangeSchemas } from "../../jsonSchemas";
import { notifications } from "../../notifications/notifications";
import { excludeSpecs, type GlobExpression } from "../../quickinput/queries";
import { themeColor } from "../../themes/themeService";
import { onDidFilesChange, workspaceFolders } from "../../workspace";
import { monacoUri } from "./documents";
import { tryEditData } from "./edits";
import { logLine } from "./log";

/** The API's numbers. */
const KINDS = { changed: 1, added: 2, deleted: 3 } as const;
const changesData = (changes: readonly FileChange[]) => changes.map(({ kind, path }) => ({ type: KINDS[kind], uri: monaco.Uri.file(path) }));
/** After this long the user hears what a rename waits for. */
const NOTICE_TIME = 500;

const slashes = (path: string) => path.replace(/\\/g, "/");

/** What a search in `root` leaves out. A pattern of another folder cannot be given to it as it is. */
export function searchExcludes(root: string, exclude: PatternData | null | undefined, hidden: GlobExpression): { specs: ExcludeSpec[]; rest?: PatternData } {
  if (exclude === null) return { specs: [] };
  const specs = excludeSpecs(hidden);
  if (!exclude) return { specs };
  const { pattern, base } = exclude;
  const inside = base ? relative(root, base.fsPath) : "";
  if (inside === undefined) return { specs, rest: exclude };
  return { specs: [...specs, { pattern: inside ? `${slashes(inside)}/${pattern}` : pattern }] };
}

async function find(include: PatternData, exclude: PatternData | null | undefined, limit: number | undefined): Promise<monaco.Uri[]> {
  if (include.base && include.base.scheme !== "file") return [];
  const roots = include.base ? [include.base.fsPath] : workspaceFolders.peek().map(({ path }) => path);
  const found = await Promise.all(
    roots.map(async (root) => {
      const { specs, rest } = searchExcludes(root, exclude, settingValue<GlobExpression>("files.exclude", {}, { resource: root }));
      const options = { excludes: specs, useIgnoreFiles: false, useGlobalIgnoreFiles: false, useParentIgnoreFiles: false, followSymlinks: settingValue("search.followSymlinks", true, { resource: root }) };
      const paths = await findFiles(root, include.pattern, options, rest ? undefined : limit);
      return rest ? paths.filter((path) => !matchGlob(rest.pattern, slashes(relative(rest.base!.fsPath, path) ?? ""))) : paths;
    }),
  );
  // A folder can be inside another one.
  const all = [...new Set(found.flat())];
  return (limit === undefined ? all : all.slice(0, limit)).map((path) => monaco.Uri.file(path));
}

/** A file of an extension, as the editor reads and writes it. */
const storeOf = (files: HostRun["host"]["files"], uri: monaco.Uri, readonly: boolean): Store => {
  const stat = async () => {
    const found = await files.stat(uri);
    return { version: { mtime: found.mtime, size: found.size }, readonly: readonly || found.readonly };
  };
  return {
    read: async () => {
      const [bytes, found] = await Promise.all([files.read(uri), stat()]);
      return { bytes, ...found };
    },
    stat: async () => (await stat()).version,
    write: async (bytes, { expect }) => {
      if (expect) {
        const { version } = await stat();
        const isOther = (a: Version, b: Version) => a.mtime !== b.mtime || a.size !== b.size;
        if (isOther(version, expect)) throw Object.assign(new Error(t("{0} has changed meanwhile.", uri.path)), { code: "ECONFLICT" });
      }
      await files.write(uri, bytes, { create: true, overwrite: true });
      return (await stat()).version;
    },
  };
};

/** The files and folders of an extension, as the window makes, moves and deletes them. */
export const treeOf = (files: HostRun["host"]["files"]): FileTree => {
  const exists = (uri: monaco.Uri) =>
    files.stat(uri).then(
      () => true,
      () => false,
    );
  const makeFolder = async (uri: monaco.Uri): Promise<void> => {
    const around = uri.with({ path: uri.path.replace(/\/[^/]*$/, "") || "/" });
    if (around.path === uri.path || (await exists(around))) return;
    await makeFolder(around);
    await files.createDirectory(around);
  };
  return {
    exists,
    create: async (uri, contents, overwrite) => {
      if (!overwrite && (await exists(uri))) throw new Error(t("{0} exists already.", uri.toString(true)));
      await makeFolder(uri);
      await files.write(uri, contents, { create: true, overwrite });
    },
    move: async (from, to, overwrite) => {
      await makeFolder(to);
      await files.move(from, to, { overwrite });
    },
    remove: (uri) => files.remove(uri, { recursive: true }),
  };
};

/** The marks of one extension's provider. Names are drawn at once, and the marks come when the extension has answered. */
export class HostDecorations {
  /** Null: there is none. */
  private readonly known = new Map<string, FileDecorationData | null>();
  /** By path, the number of the last question. Answers to earlier ones do not count. */
  private readonly asked = new Map<string, number>();
  private questions = 0;
  private told = false;

  constructor(private readonly ask: (path: string) => Promise<FileDecorationData | undefined>) {}

  readonly provide = (path: string, isFolder: boolean): FileDecoration | undefined => {
    const own = this.known.get(path);
    if (own === undefined && !this.asked.has(path)) this.request(path);
    // A folder shows that something in it has a mark.
    const inside = !own && isFolder ? this.inside(path) : undefined;
    const data = own ?? inside;
    if (!data) return undefined;
    return { letter: inside ? undefined : data.badge?.slice(0, 2), tooltip: inside ? t("Contains emphasized items") : data.tooltip, color: data.color && themeColor(data.color), bubble: !!inside };
  };

  private inside(folder: string): FileDecorationData | undefined {
    for (const [path, data] of this.known) if (data?.propagate && path !== folder && relative(folder, path) !== undefined) return data;
    return undefined;
  }

  private request(path: string): void {
    const question = ++this.questions;
    this.asked.set(path, question);
    void this.ask(path)
      .catch(() => undefined)
      .then((data) => {
        if (this.asked.get(path) !== question) return;
        this.asked.delete(path);
        const before = this.known.get(path);
        this.known.set(path, data ?? null);
        if (data || before) this.tell();
      });
  }

  /** Once for all that come together. */
  private tell(): void {
    if (this.told) return;
    this.told = true;
    queueMicrotask(() => {
      this.told = false;
      decorationsChanged();
    });
  }

  /** What is known stays until the new answer is there, so that nothing flickers. */
  changed(paths: readonly string[] | undefined): void {
    const shown = new Set([...this.known.keys(), ...this.asked.keys()]);
    for (const path of paths ?? shown) if (shown.has(path)) this.request(path);
  }
}

export function fileServices({ host, store }: HostRun): WindowServices["files"] {
  const watches = new Map<number, Promise<() => void>>();
  const providers = new Map<string, { dispose(): void }>();
  const decorations = new Map<number, { source: HostDecorations; remove(): void }>();
  store.add({
    dispose: () => {
      for (const watching of watches.values()) void watching.then((stop) => stop());
      for (const provider of providers.values()) provider.dispose();
      for (const { remove } of decorations.values()) remove();
    },
  });

  return {
    find,
    onWatch: (id, path, recursive) => {
      const start = watch(path, [], (changes) => host.files.onChanged(changesData(changes)), recursive);
      watches.set(
        id,
        start.catch((error: unknown) => {
          // Often a folder that may come to be. An extension cannot be told.
          logLine("debug", `Cannot watch ${path}: ${errorMessage(error)}`);
          return () => undefined;
        }),
      );
    },
    onUnwatch: (id) => {
      void watches.get(id)?.then((stop) => stop());
      watches.delete(id);
    },
    trash: (uri) => deletePath(uri.fsPath, true),
    readOwn: async (uri) => {
      if (uri.scheme !== "vscode") throw new Error(t("{0}: has no files of the app.", uri.scheme));
      const { bytes } = await (await resources.store(monacoUri(uri))).read();
      return bytes;
    },
    onProvider: (scheme, { readonly }) => {
      providers.get(scheme)?.dispose();
      providers.set(scheme, resources.register(scheme, (uri) => storeOf(host.files, uri, readonly), treeOf(host.files)));
    },
    onProviderGone: (scheme) => {
      providers.get(scheme)?.dispose();
      providers.delete(scheme);
    },
    onProviderChanges: (changes) => resources.changed(changes.map(({ uri }) => monacoUri(uri))),
    onDecorationProvider: (id) => {
      const source = new HostDecorations((path) => host.files.decorate(id, monaco.Uri.file(path)));
      decorations.set(id, { source, remove: registerDecorationProvider(source.provide) });
    },
    onDecorationProviderGone: (id) => {
      decorations.get(id)?.remove();
      decorations.delete(id);
    },
    onDecorationsChanged: (id, uris?: UriLike[]) => decorations.get(id)?.source.changed(uris?.filter(({ scheme }) => scheme === "file").map(({ fsPath }) => monaco.Uri.file(fsPath).fsPath)),
  };
}

const CHANGING = {
  create: t("Extensions are making changes for files that are created."),
  rename: t("Extensions are making changes for files that are renamed."),
  delete: t("Extensions are making changes for files that are deleted."),
};

/** Tells the host of changes, and lets extensions take part in what the user does with files. */
export function followFiles({ host, store }: HostRun): void {
  store.add(onDidFilesChange((changes) => host.files.onChanged(changesData(changes))));
  store.add(onDidChangeSchemas((uris) => host.files.onChanged(uris.map((uri) => ({ type: KINDS.changed, uri })))));
  store.add(
    registerFileOperationParticipant({
      before: async (operation, files) => {
        const source = new monaco.CancellationTokenSource();
        let notice: number | undefined;
        const timer = setTimeout(() => {
          const skip = { label: t("Skip"), run: () => source.cancel() };
          notice = notifications.info(CHANGING[operation], { source: t("Extensions"), progress: "running", actions: [skip] });
        }, NOTICE_TIME);
        try {
          const edits = await host.files.willRun(operation, files, source.token);
          if (edits.length) await tryEditData(edits);
        } catch (error) {
          if (!source.token.isCancellationRequested) throw error;
        } finally {
          clearTimeout(timer);
          if (notice !== undefined) notifications.close(notice);
          source.dispose();
        }
      },
      after: (operation, files) => host.files.onDidRun(operation, files),
    }),
  );
}
