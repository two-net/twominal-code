// The page's entry. It shows the splash screen and then loads the workbench,
// which is several megabytes of script: keep this and what it imports small,
// with nothing of Monaco, Preact or the workbench.

import "./styles.css";
import "./splash.css";
import { error as logError } from "@tauri-apps/plugin-log";
import { monacoTexts } from "virtual:monaco-texts";
import { language, pseudo, t } from "./base/l10n";
import { splash } from "./splash";

// The web view's own menu (Reload, Inspect Element) never shows, as no such
// menu does in VS Code: what has a menu opens it itself, and a text field's
// comes from the workbench (workbench/ui/contextMenu.ts).
window.addEventListener("contextmenu", (e) => e.preventDefault());

// Uncaught errors go to the app log (stderr and the log file) as well as the console.
window.addEventListener("error", (e) => void logError(`Uncaught: ${e.error?.stack ?? e.message}`));
window.addEventListener("unhandledrejection", (e) => {
  // A cancellation is not an error, as in VS Code. Monaco's WebKit clipboard
  // workaround cancels the previous pending write on every click.
  if (e.reason?.name === "Canceled") {
    e.preventDefault();
    return;
  }
  void logError(`Unhandled rejection: ${e.reason?.stack ?? e.reason}`);
});

async function load(): Promise<void> {
  splash.begin();
  splash.stage(t("Loading the workbench"));
  document.documentElement.lang = language;
  // Monaco looks its texts up while it loads. One of them in English is no reason not to start.
  const texts = monacoTexts[language]?.().catch(() => undefined);
  // Monaco can mark its texts itself.
  if (pseudo) (globalThis as { _VSCODE_NLS_LANGUAGE?: string })._VSCODE_NLS_LANGUAGE = "pseudo";
  await splash.drawn();
  await texts;
  const { start } = await import("./main");
  await start();
}

load().catch((err) => {
  console.error(err);
  // WebKit's stack leaves out the message.
  void logError(`Window start failed: ${err?.message ?? err}\n${err?.stack ?? ""}`);
  splash.failed(err);
});
