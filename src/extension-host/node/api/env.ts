// vscode.env, vscode.l10n and the secrets of an extension (SRS EXT-6).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type * as vscode from "vscode";
import type { HostServices } from "../../protocol/services";
import { asUri } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { Uri } from "./basics";
import { LogLevel, UIKind } from "./enums";
import { EventEmitter } from "./events";

/** Never fires: these things do not change while the app runs. */
const never = <T>(): vscode.Event<T> => new EventEmitter<T>().event;

/** This app sends nothing to anybody, and says so to extensions: their own senders are never called. */
function telemetryLogger(sender: vscode.TelemetrySender): vscode.TelemetryLogger {
  if (typeof sender?.sendEventData !== "function" || typeof sender.sendErrorData !== "function") throw new TypeError("TelemetrySender must have the functions sendEventData and sendErrorData");
  return Object.freeze<vscode.TelemetryLogger>({
    onDidChangeEnableStates: never(),
    isUsageEnabled: false,
    isErrorsEnabled: false,
    logUsage: () => undefined,
    logError: () => undefined,
    dispose: () => undefined,
  });
}

export function createEnv({ window, init }: Host): typeof vscode.env {
  const { name, uriScheme, language, sessionId, machineId, windowId } = init.app;
  return Object.freeze<typeof vscode.env>({
    appName: name,
    // The host is in `resources/host`.
    appRoot: dirname(import.meta.dirname),
    appHost: "desktop",
    uriScheme,
    language,
    clipboard: Object.freeze({ readText: () => window.env.readClipboard(), writeText: (text: string) => window.env.writeClipboard(String(text)) }),
    machineId,
    sessionId,
    isNewAppInstall: false,
    isAppPortable: false,
    isTelemetryEnabled: false,
    onDidChangeTelemetryEnabled: never(),
    onDidChangeShell: never(),
    createTelemetryLogger: (sender) => telemetryLogger(sender),
    remoteName: undefined,
    shell: init.shell,
    uiKind: UIKind.Desktop,
    openExternal: (target) => window.env.openExternal(asUri(target, "target")),
    // The app and its browser are on one computer, so an address is right as it is. A link to the app says which window it is for.
    asExternalUri: async (target) => {
      const uri = asUri(target, "target");
      return uri.scheme === uriScheme ? uri.with({ query: [uri.query, `windowId=${windowId}`].filter(Boolean).join("&") }) : uri;
    },
    logLevel: LogLevel.Info,
    onDidChangeLogLevel: never(),
  });
}

type Texts = Record<string, string | { message: string }>;

export function createL10n(extension: Extension, language: string): typeof vscode.l10n {
  const folder = extension.data.manifest.l10n;
  let bundle: Record<string, string> | undefined;
  let uri: vscode.Uri | undefined;
  // English is what the program has in it.
  if (typeof folder === "string" && language !== "en") {
    const path = join(extension.data.path, folder, `bundle.l10n.${language}.json`);
    try {
      const texts = JSON.parse(readFileSync(path, "utf8")) as Texts;
      bundle = Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, typeof text === "string" ? text : text.message]));
      uri = Uri.file(path);
    } catch {
      // Not translated to this language.
    }
  }
  const put = (text: string, values: Record<string, unknown>) => text.replace(/\{([^{}]+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
  return Object.freeze({
    bundle,
    uri,
    t: (what: string | { message: string; args?: unknown[] | Record<string, unknown>; comment: string | string[] }, ...rest: unknown[]) => {
      const message = typeof what === "string" ? what : what.message;
      const [first] = rest;
      const args = typeof what === "string" ? (typeof first === "object" && first !== null ? first : rest) : (what.args ?? {});
      // With a comment for the translators, the comment is part of the key.
      const comment = typeof what === "string" ? "" : [what.comment ?? []].flat().join("");
      return put(bundle?.[comment ? `${message}/${comment}` : message] ?? message, args as Record<string, unknown>);
    },
  }) as typeof vscode.l10n;
}

export class Secrets {
  private readonly changed = new EventEmitter<{ extension: string; key: string }>();

  constructor(private readonly host: Host) {}

  readonly service: HostServices["secrets"] = { onChanged: (extension, key) => this.changed.fire({ extension, key }) };

  /** Each extension sees only its own. */
  storage(extension: Extension): vscode.SecretStorage {
    const { secrets } = this.host.window;
    const own = extension.key;
    const keyed = (key: string) => {
      if (typeof key !== "string") throw new Error("Illegal argument: key must be a string");
      return key;
    };
    return Object.freeze<vscode.SecretStorage>({
      keys: () => secrets.keys(own),
      get: async (key) => secrets.get(own, keyed(key)),
      store: async (key, value) => secrets.store(own, keyed(key), String(value)),
      delete: async (key) => secrets.remove(own, keyed(key)),
      onDidChange: (listener, thisArgs, disposables) =>
        extension.event(this.changed.event)((event) => event.extension === own && listener.call(thisArgs, Object.freeze({ key: event.key })), undefined, disposables),
    });
  }
}
