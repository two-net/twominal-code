// The extension host (SRS EXT-1, EXT-8): a process of its own for each
// window, which runs the programs of extensions. The app starts it with the
// Node.js that it brings along.

import { fileURLToPath } from "node:url";
import { format } from "node:util";
import { ApiParts } from "./api/api";
import { setErrorReporter } from "./api/events";
import { Activator } from "./activator";
import { connect } from "./connection";
import { flushBackups } from "./api/customEditors";
import { createContext, flushMementos } from "./context";
import { currentExtension, Extensions } from "./extension";
import type { Host } from "./host";
import { installVscodeModule } from "./loader";
import type { HostServices, InitData } from "../protocol/services";

// Several extensions read their translations through this variable.
process.env.VSCODE_NLS_CONFIG ??= JSON.stringify({ userLocale: "en", osLocale: "en", resolvedLanguage: "en", locale: "en", availableLanguages: {} });

const connection = await connect((text, error) => report(error, text));
const { rpc } = connection;
const { log } = rpc.remote;

let extensions = new Extensions([]);

/** Whose error it is: what ran when it was thrown, or whose file it comes from. */
function ownerOf(error: unknown): string | undefined {
  const running = currentExtension();
  if (running) return running.id;
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  for (const [, url, path] of stack.matchAll(/(?:\(|at )(?:(file:\/\/\/(?:[A-Z]:)?[^():]+)|((?:\/|[A-Z]:\\)[^():]+))/gi)) {
    const extension = extensions.ofFile(url ? fileURLToPath(url) : path!);
    if (extension) return extension.id;
  }
  return undefined;
}

function report(error: unknown, text?: string): void {
  const said = error instanceof Error ? (error.stack ?? String(error)) : String(error);
  const cause = error instanceof Error && error.cause instanceof Error ? `\nCaused by: ${error.cause.stack ?? String(error.cause)}` : "";
  log.onLine("error", `${text ? `${text}: ` : ""}${said}${cause}`, ownerOf(error));
}
setErrorReporter(report);

// One extension's mistake must not end the others.
process.on("uncaughtException", (error) => report(error));
process.on("unhandledRejection", (reason) => {
  if (reason instanceof Error && reason.name === "Canceled") return;
  report(reason);
});
// With this, the log knows whose words they are. What others write to the streams comes as it is.
for (const level of ["log", "info", "debug", "trace", "warn", "error"] as const) {
  console[level] = (...args: unknown[]) => log.onLine(level === "log" ? "info" : level, format(...args), currentExtension()?.id);
}
// Node.js would write these to the stream for errors, which they are not.
process.removeAllListeners("warning");
process.on("warning", ({ name, message }) => log.onLine("warn", `${name}: ${message}`, currentExtension()?.id));
const exit = process.exit.bind(process);
process.exit = ((code?: number) => {
  report(new Error(`An extension called process.exit(${code ?? ""}). That was not done.`));
}) as typeof process.exit;
process.abort = (() => report(new Error("An extension called process.abort(). That was not done."))) as typeof process.abort;

let activator: Activator | undefined;

async function start(init: InitData): Promise<void> {
  if (activator) throw new Error("The extension host has started already.");
  extensions = new Extensions(init.extensions);
  connection.watch(extensions);
  activator = new Activator({
    extensions,
    folders: init.workspace.folders.map(({ uri }) => uri.fsPath),
    createContext: async (extension) => {
      // Extensions ask for addresses of their pages' files without waiting.
      extension.pagePort = await rpc.remote.webviews.port(extension.id).catch(() => undefined);
      return createContext(extension, {
        init,
        extensionOf: (one) => parts.extensions.object(one),
        secrets: (extension) => parts.secrets.storage(extension),
        environment: (extension) => parts.terminals.environment(extension),
        languageModels: (extension) => parts.models.accessOf(extension),
      });
    },
    onStats: (stats) => rpc.remote.extensions.onStats({ ...stats }),
  });
  const host: Host = { window: rpc.remote, init, extensions, activator, log: (level, text, extension) => log.onLine(level, text, extension) };
  const parts = new ApiParts(host);
  parts.extensions.onList = () => connection.watch(extensions);
  installVscodeModule(extensions, (extension) => parts.create(extension));
  rpc.serve(parts.services);
}

/** Extensions start when the host knows what is open, as they look at it at once. */
async function run(): Promise<void> {
  // The window goes on meanwhile.
  void activator?.startUp();
}

let stopping: Promise<void> | undefined;
const stop = () => (stopping ??= (activator?.stop() ?? Promise.resolve()).then(() => Promise.all([flushMementos(), flushBackups()])).then(() => undefined));

rpc.serve({ lifecycle: { start, run, stop } } satisfies Pick<HostServices, "lifecycle">);

// The window closed, was loaded again, or wants another host.
void connection.closed
  .then(stop)
  .then(connection.release)
  .finally(() => exit(0));
