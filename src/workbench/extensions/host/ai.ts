// AI between the window and the extension host (SRS EXT-15). The window has
// the models, which are the user's agents, and the threads in which chat
// participants answer. The host has what extensions bring: models, tools,
// tool servers and participants.

import { computed, effect } from "@preact/signals";
import { asksFirst } from "../../../agent-host/catalog";
import { RequestRefused, RequestStopped } from "../../../agent-host/modelRequests";
import { t } from "../../../base/l10n";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { ModelData, WindowAi } from "../../../extension-host/protocol/ai";
import { cancelled } from "../../../extension-host/protocol/rpc";
import { allow, accessOf, revoke } from "../../accounts/access";
import { agentHost } from "../../agents/agentsService";
import { contributedTools } from "../../agents/extensionAi";
import { partOfPiece, questionOf, signalOf } from "../../agents/modelParts";
import { agentModels, extensionModels, sessionOf } from "../../agents/participants";
import { executeCommand } from "../../commands";
import { notifications } from "../../notifications/notifications";
import { product } from "../../product";
import { quickInput } from "../../quickinput/quickinput";
import { ask } from "../../ui/ask";
import { workspaceFolders } from "../../workspace";
import { extensionCatalog } from "../extensionsService";
import { monacoCommand } from "./languageData";

/** Not one that extensions know, such as "copilot": they would take these for models that they are not. */
export const VENDOR = "twominal";
/** Nobody says how much an agent takes. This much all of them do. */
const MAX_TOKENS = 100_000;

/** The agents that extensions can ask: those that can be made to ask before they do something. */
const models = computed((): ModelData[] =>
  agentHost()
    .catalog.ready.value.filter(asksFirst)
    .map(({ id, name, installed }) => ({ id, vendor: VENDOR, family: id, version: installed?.version ?? "", name, detail: t("Your agent"), maxInputTokens: MAX_TOKENS })),
);

const nameOf = (extension: string) => extensionCatalog.entry(extension)?.name ?? extension;

// ---- Who may ask ----

// Kept beside the accounts that extensions may use: it is the same question.
const SERVICE = "twominal.agents";
const ACCOUNT = "models";
/** Those that the user refused. They are asked about again when the window opens anew. */
const refused = new Set<string>();
const asking = new Map<string, Promise<boolean>>();
/** Tells the host that runs now. */
let tellAccess: (extension: string, allowed: boolean | undefined) => void = () => undefined;

async function decide(extension: string, reason: string | undefined): Promise<boolean> {
  if ((await accessOf(SERVICE)).allowed(extension, ACCOUNT)) return true;
  if (refused.has(extension)) return false;
  const text = [
    t("The extension “{0}” wants to use your agents as language models.", nameOf(extension)),
    reason,
    t("What it asks is sent to an agent with your account there, and counts as your use. The agent may read files of this workspace for it. It changes nothing and runs no commands."),
  ];
  const yes = (await ask(text.filter(Boolean).join("\n\n"), "info", ["Allow", "Don't Allow"])) === 0;
  if (yes) await allow(SERVICE, ACCOUNT, extension);
  else refused.add(extension);
  tellAccess(extension, yes);
  return yes;
}

/** The user is asked once, also if the extension asks several things at the same time. */
function mayAsk(id: string, reason: string | undefined): Promise<boolean> {
  const extension = id.toLowerCase();
  let asked = asking.get(extension);
  if (!asked) asking.set(extension, (asked = decide(extension, reason).finally(() => asking.delete(extension))));
  return asked;
}

/** Lets the user take back what they allowed. */
export async function manageModelAccess(): Promise<void> {
  const allowed = (await accessOf(SERVICE)).extensions(ACCOUNT);
  const all = [...new Set([...allowed, ...refused])].sort();
  if (!all.length) return void notifications.info(t("No extension has asked to use your agents as language models."));
  const items = all.map((extension) => ({ label: nameOf(extension), description: extension, extension }));
  const chosen = await quickInput.pickMany(items, { title: t("Extensions That May Use Your Agents as Language Models"), placeholder: t("Those that may"), matchOnDescription: true, checked: items.filter(({ extension }) => allowed.includes(extension)) });
  if (!chosen) return;
  for (const item of items) {
    const { extension } = item;
    const now = chosen.includes(item);
    if (now === allowed.includes(extension)) continue;
    refused.delete(extension);
    if (now) await allow(SERVICE, ACCOUNT, extension);
    else await revoke(SERVICE, ACCOUNT, extension);
    tellAccess(extension, now || undefined);
  }
}

// ---- The services ----

/** An error whose code the API has. */
const failure = (message: string, code: string) => Object.assign(new Error(message), { code });

export function aiServices({ host, store }: HostRun): WindowAi {
  store.add({ dispose: () => void (extensionModels.value = []) });
  return {
    onModels: (found) => void (extensionModels.value = found),
    mayAsk,
    request: async (id, model, request, cancel) => {
      const found = models.peek().find((one) => one.id === model);
      if (!found) throw failure(t("This agent is not there any more."), "NotFound");
      const folder = workspaceFolders.peek()[0]?.path ?? product.paths.dataDir;
      try {
        await agentHost().models.ask(found, folder, request.extension, questionOf(request), (piece) => partOfPiece(piece).forEach((part) => host.ai.onPart(id, part)), signalOf(cancel));
      } catch (error) {
        if (error instanceof RequestStopped) throw cancelled();
        throw error instanceof RequestRefused ? failure(error.message, "Blocked") : error;
      }
    },
    onAnswer: (session, part) => {
      const command = part.type === "button" ? monacoCommand(part.command) : undefined;
      sessionOf(session)?.onPart(part, () => command && void executeCommand(command.id, ...(command.arguments ?? [])).catch((error: unknown) => notifications.error(error instanceof Error ? error.message : String(error))));
    },
    mayUseTool: async (call, name, input, preview, session, cancel) => {
      const conversation = session === undefined ? undefined : sessionOf(session);
      if (conversation) return conversation.mayUseTool(call, name, input, preview, signalOf(cancel));
      // What an extension does by itself it could do without the tool. The tool's own extension may want the question.
      if (!preview.confirm) return true;
      const { title, message } = preview.confirm;
      const tool = contributedTools.peek().find((one) => one.name === name);
      return (await ask([title, message, tool && `This is the tool “${tool.title}” of the extension “${tool.from}”.`].filter(Boolean).join("\n\n"), "info", ["Allow", "Don't Allow"])) === 0;
    },
    onToolEnded: (call, session, error) => void (session !== undefined && sessionOf(session)?.toolEnded(call, error)),
  };
}

/** Tells the host of the models, and who may ask them. */
export function followAi({ host, store }: HostRun): void {
  store.add({
    dispose: effect(() => {
      agentModels.value = models.value;
      host.ai.onModels(models.value);
    }),
  });
  const tell = (extension: string, allowed: boolean | undefined) => host.ai.onAccess(extension, allowed);
  tellAccess = tell;
  store.add({ dispose: () => void (tellAccess === tell && (tellAccess = () => undefined)) });
  for (const extension of refused) tell(extension, false);
  void accessOf(SERVICE).then(
    (access) => access.extensions(ACCOUNT).forEach((extension) => tell(extension, true)),
    () => undefined,
  );
}
