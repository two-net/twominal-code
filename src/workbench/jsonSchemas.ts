// The schemas that Monaco's JSON language checks files with and completes
// from: those of settings.json and keybindings.json, and files that
// extensions bring (SRS EXT-5). The files are read once there is JSON to use
// them for.

import { parse } from "jsonc-parser";
import { toDisposable, type Disposable } from "../base/event";
import { monaco } from "../editor-core/monaco";
import { errorMessage, readTextFile } from "../platform/ipc";
import { mainLog } from "./output/output";

export interface JsonSchema {
  uri: string;
  /** Names or patterns of the files it is for. */
  fileMatch: string[];
  schema: unknown;
}

let own: readonly JsonSchema[] = [];
/** Those that are made here, from what extensions say. */
const made = new Map<string, { fileMatch: string[]; make: () => unknown }>();
const contributed = new Set<{ fileMatch: string[]; path: string }>();
/** Schemas by the path of their file. Undefined for one that cannot be read. */
const files = new Map<string, Promise<unknown>>();
let hasJson = false;
let following = false;
let asked = 0;

async function read(path: string): Promise<unknown> {
  try {
    const text = await readTextFile(path);
    if (text === undefined) throw new Error("it does not exist");
    return parse(text) as unknown;
  } catch (error) {
    mainLog.warn(`Cannot read the JSON schema ${path}: ${errorMessage(error)}`);
    return undefined;
  }
}

async function update(): Promise<void> {
  const turn = ++asked;
  const entries = hasJson ? [...contributed] : [];
  const apply = (others: JsonSchema[]) => {
    const { jsonDefaults } = monaco.json;
    jsonDefaults.setDiagnosticsOptions({ ...jsonDefaults.diagnosticsOptions, validate: true, schemas: [...own, ...(hasJson ? [...made] : []).map(([uri, { fileMatch, make }]) => ({ uri, fileMatch, schema: make() })), ...others] });
  };
  if (!entries.length) return apply([]);
  const schemas = await Promise.all(
    entries.map(async ({ fileMatch, path }): Promise<JsonSchema[]> => {
      if (!files.has(path)) files.set(path, read(path));
      const schema = await files.get(path);
      return schema === undefined ? [] : [{ uri: monaco.Uri.file(path).toString(), fileMatch, schema }];
    }),
  );
  // Something else may have come or gone while the files were read.
  if (turn === asked) apply(merge(schemas.flat()));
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

export function setOwnJsonSchemas(schemas: readonly JsonSchema[]): void {
  own = schemas;
  void update();
}

/** A schema of the app that is made when there is JSON, and again when it is set again. */
export function setMadeJsonSchema(uri: string, fileMatch: string[], make: () => unknown): void {
  made.set(uri, { fileMatch, make });
  follow();
  if (hasJson) void update();
}

function follow(): void {
  if (following) return;
  following = true;
  for (const language of ["json", "jsonc"]) {
    monaco.languages.onLanguageEncountered(language, () => {
      if (hasJson) return;
      hasJson = true;
      void update();
    });
  }
}

export function contributeJsonSchema(entry: { fileMatch: string[]; path: string }): Disposable {
  follow();
  contributed.add(entry);
  if (hasJson) void update();
  return toDisposable(() => {
    contributed.delete(entry);
    // An update of the extension may bring another text.
    files.delete(entry.path);
    if (hasJson) void update();
  });
}
