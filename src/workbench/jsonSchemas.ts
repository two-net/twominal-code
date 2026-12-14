// The schemas that JSON files are checked with and completed from: the
// app's own, such as that of settings.json, and files that extensions bring
// (SRS EXT-5).
//
// The JSON extension that comes with the app finds those of extensions by
// itself, and reads the app's own as files under "vscode://schemas/", where
// extensions expect them as well. Monaco's JSON language, which is there
// while extensions do not run, is given them all. The files are read once
// there is JSON to use them for.

import { effect } from "@preact/signals";
import { parse } from "jsonc-parser";
import { Emitter, toDisposable, type Disposable } from "../base/event";
import { t } from "../base/l10n";
import { monaco } from "../editor-core/monaco";
import { monacoServices } from "../editor-core/monacoServices";
import { resources } from "../editor-core/resources";
import { errorMessage, readTextFile } from "../platform/ipc";
import { mainLog } from "./output/output";

interface OwnSchema {
  /** Names or patterns of the files it is for. */
  fileMatch: string[];
  make: () => unknown;
}

/** Says which of the app's own schemas is for which files. */
export const SCHEMA_REGISTRY = "vscode://schemas/registry.json";

/** By address. Each is made when it is asked for. */
const own = new Map<string, OwnSchema>();
const contributed = new Set<{ fileMatch: string[]; path: string }>();
/** Schemas by the path of their file. Undefined for one that cannot be read. */
const files = new Map<string, Promise<unknown>>();
let hasJson = false;
let asked = 0;

const changeEmitter = new Emitter<readonly monaco.Uri[]>();
/** Addresses of the app's own schemas that say something else now. */
export const onDidChangeSchemas = changeEmitter.event;

async function read(path: string): Promise<unknown> {
  try {
    const text = await readTextFile(path);
    if (text === undefined) throw new Error(t("it does not exist"));
    return parse(text) as unknown;
  } catch (error) {
    mainLog.warn(`Cannot read the JSON schema ${path}: ${errorMessage(error)}`);
    return undefined;
  }
}

interface JsonSchema {
  uri: string;
  fileMatch: string[];
  schema: unknown;
}

/** Tells Monaco's JSON language, if it is used. */
async function update(): Promise<void> {
  const turn = ++asked;
  if (!hasJson || !monacoServices.peek().has("json")) return;
  const schemas = await Promise.all(
    [...contributed].map(async ({ fileMatch, path }): Promise<JsonSchema[]> => {
      if (!files.has(path)) files.set(path, read(path));
      const schema = await files.get(path);
      return schema === undefined ? [] : [{ uri: monaco.Uri.file(path).toString(), fileMatch, schema }];
    }),
  );
  // Something else may have come or gone while the files were read.
  if (turn !== asked) return;
  const { jsonDefaults } = monaco.json;
  const made = [...own].map(([uri, { fileMatch, make }]) => ({ uri, fileMatch, schema: make() }));
  jsonDefaults.setDiagnosticsOptions({ ...jsonDefaults.diagnosticsOptions, validate: true, schemas: [...made, ...merge(schemas.flat())] });
}

/** A file that several entries name is one schema: the JSON language tells them apart by address. */
function merge(schemas: readonly JsonSchema[]): JsonSchema[] {
  const byUri = new Map<string, JsonSchema>();
  for (const schema of schemas) {
    const known = byUri.get(schema.uri);
    byUri.set(schema.uri, known ? { ...known, fileMatch: [...new Set([...known.fileMatch, ...schema.fileMatch])] } : schema);
  }
  return [...byUri.values()];
}

/** A schema of the app's own. Setting it again says that it is another one now. */
export function setJsonSchema(uri: string, fileMatch: string[], make: () => unknown): void {
  const isNew = own.get(uri)?.fileMatch.join() !== fileMatch.join();
  own.set(uri, { fileMatch, make });
  changeEmitter.fire([uri, ...(isNew ? [SCHEMA_REGISTRY] : [])].map((address) => monaco.Uri.parse(address)));
  void update();
}

export function contributeJsonSchema(entry: { fileMatch: string[]; path: string }): Disposable {
  contributed.add(entry);
  void update();
  return toDisposable(() => {
    contributed.delete(entry);
    // An update of the extension may bring another text.
    files.delete(entry.path);
    void update();
  });
}

function textOf(uri: monaco.Uri): string {
  const address = uri.toString(true);
  if (address === SCHEMA_REGISTRY) return JSON.stringify({ schemas: [...own].map(([url, { fileMatch }]) => ({ url, fileMatch })) });
  const schema = own.get(address);
  if (!schema) throw new Error(t("The app has no {0}.", address));
  return JSON.stringify(schema.make(), null, 2);
}

/** Call once, before there is JSON. */
export function startJsonSchemas(): void {
  const version = (uri: monaco.Uri) => {
    const bytes = new TextEncoder().encode(textOf(uri));
    return { bytes, version: { mtime: 0, size: bytes.length }, readonly: true };
  };
  resources.register("vscode", (uri) => ({
    read: async () => version(uri),
    stat: async () => version(uri).version,
    write: () => Promise.reject(new Error(t("This file belongs to the app."))),
  }));
  onDidChangeSchemas((uris) => resources.changed(uris));
  for (const language of ["json", "jsonc"]) {
    monaco.languages.onLanguageEncountered(language, () => {
      if (hasJson) return;
      hasJson = true;
      void update();
    });
  }
  effect(() => {
    if (monacoServices.value.has("json")) void update();
  });
}
