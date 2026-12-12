// An extension's manifest: `package.json`, with the texts of
// `package.nls.json` put in. It is read leniently. Authors write it by hand,
// and VS Code accepts much that its documentation does not.

type Json = Record<string, unknown>;

export interface ExtensionManifest {
  publisher: string;
  name: string;
  version: string;
  displayName: string;
  description: string;
  engine: string | undefined;
  /** The program for Node.js. */
  main: string | undefined;
  /** The program for a browser. */
  browser: string | undefined;
  /** Its program is an ES module unless the file name says otherwise. */
  esm: boolean;
  activationEvents: readonly string[];
  /** By contribution point, as the author wrote it. */
  contributes: Readonly<Json>;
  /** In lower case. */
  extensionDependencies: readonly string[];
  /** In lower case. */
  extensionPack: readonly string[];
  extensionKind: readonly string[];
  categories: readonly string[];
  keywords: readonly string[];
  /** A path in the extension's folder. */
  icon: string | undefined;
  license: string | undefined;
  homepage: string | undefined;
  repository: string | undefined;
  bugs: string | undefined;
  /** Whether it works in a folder that is not trusted (SRS EXT-10). */
  untrustedWorkspaces: { supported: boolean | "limited"; description?: string; restrictedConfigurations: readonly string[] } | undefined;
  /** Unstable APIs it would like to use. This app has none of them (EXT-12). */
  proposals: readonly string[];
  /** All of it, for `Extension.packageJSON`. */
  json: Readonly<Json>;
}

/** VS Code's rule for ids: publisher.name. */
const EXTENSION_ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-_.]*$/i;
export const isExtensionId = (text: unknown): text is string => typeof text === "string" && EXTENSION_ID.test(text);
/** Ids differ in more than upper and lower case, or they are the same. */
export const extensionKey = (id: string) => id.toLowerCase();

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const string = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const url = (value: unknown) => string(value) ?? (isObject(value) ? string(value.url) : undefined);

/** Replaces each `%key%` with its text. One that has none stays as it is. */
export function translate(value: unknown, texts: Readonly<Json>): unknown {
  if (typeof value === "string") {
    if (value.length < 3 || value[0] !== "%" || value.at(-1) !== "%") return value;
    const text = texts[value.slice(1, -1)];
    // A text can come with a comment for translators.
    return string(text) ?? (isObject(text) ? string(text.message) : undefined) ?? value;
  }
  if (Array.isArray(value)) return value.map((item) => translate(item, texts));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, translate(item, texts)]));
  return value;
}

function untrusted(value: unknown): ExtensionManifest["untrustedWorkspaces"] {
  if (!isObject(value) || (typeof value.supported !== "boolean" && value.supported !== "limited")) return undefined;
  return { supported: value.supported, description: string(value.description), restrictedConfigurations: strings(value.restrictedConfigurations) };
}

/** Reads a manifest; undefined if it does not say which extension it is. */
export function readManifest(json: unknown, texts?: unknown): ExtensionManifest | undefined {
  if (!isObject(json)) return undefined;
  const all = translate(json, isObject(texts) ? texts : {}) as Json;
  const { publisher, name, version } = all;
  if (typeof publisher !== "string" || typeof name !== "string" || typeof version !== "string" || !isExtensionId(`${publisher}.${name}`)) return undefined;
  const ids = (value: unknown) => [...new Set(strings(value).filter(isExtensionId).map(extensionKey))];
  const kind = all.extensionKind;
  return {
    publisher,
    name,
    version,
    displayName: string(all.displayName) ?? name,
    description: string(all.description) ?? "",
    engine: isObject(all.engines) ? string(all.engines.vscode) : undefined,
    main: string(all.main),
    browser: string(all.browser),
    esm: all.type === "module",
    activationEvents: strings(all.activationEvents),
    contributes: isObject(all.contributes) ? all.contributes : {},
    extensionDependencies: ids(all.extensionDependencies).filter((id) => id !== extensionKey(`${publisher}.${name}`)),
    extensionPack: ids(all.extensionPack),
    extensionKind: typeof kind === "string" ? [kind] : strings(kind),
    categories: strings(all.categories),
    keywords: strings(all.keywords),
    icon: string(all.icon),
    license: string(all.license),
    homepage: string(all.homepage),
    repository: url(all.repository),
    bugs: url(all.bugs),
    untrustedWorkspaces: untrusted(isObject(all.capabilities) ? all.capabilities.untrustedWorkspaces : undefined),
    proposals: strings(all.enabledApiProposals),
    json: all,
  };
}

export const manifestId = (manifest: Pick<ExtensionManifest, "publisher" | "name">) => `${manifest.publisher}.${manifest.name}`;
