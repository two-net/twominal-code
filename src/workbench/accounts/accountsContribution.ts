// The Accounts menu (SRS EXT-6): who one is where, which extensions use
// that, and those that would like to.

import { t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { ask } from "../ui/ask";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import type { AccountData } from "../../extension-host/protocol/accounts";
import { accessOf, revoke } from "./access";
import { accountsIn, grant, services, wishes, type Service, type Wish } from "./accounts";

const CATEGORY = t("Accounts");
/** What an extension is called, by its id. */
let nameOf: (extension: string) => string = (id) => id;
export function setExtensionNames(names: typeof nameOf): void {
  nameOf = names;
}

interface Account {
  service: Service;
  account: AccountData;
}

async function accounts(): Promise<Account[]> {
  const lists = await Promise.all(
    services.peek().map(async (service) => {
      const sessions = await service.sessions().catch((error: unknown) => (notifications.warn(t("The accounts of {0} cannot be read: {1}", service.label, errorMessage(error))), []));
      return accountsIn(sessions).map((account) => ({ service, account }));
    }),
  );
  return lists.flat();
}

async function report(what: () => Promise<unknown>): Promise<void> {
  try {
    await what();
  } catch (error) {
    notifications.error(errorMessage(error));
  }
}

const titleOf = ({ asker, service, signedIn }: Wish) => (signedIn ? t("Grant access to {0} for {1}... (1)", service.label, asker.name) : t("Sign in with {0} to use {1} (1)", service.label, asker.name));

async function showMenu(): Promise<void> {
  const all = await accounts();
  const items: ContextMenuItem[] = [
    ...wishes.peek().map((wish) => ({ label: titleOf(wish), choice: () => report(() => grant(wish)) })),
    "-",
    ...all.map((one) => ({
      label: `${one.account.label} (${one.service.label})`,
      items: [
        { label: t("Manage Trusted Extensions"), choice: () => report(() => manage(one)) },
        { label: t("Sign Out"), choice: () => report(() => signOut(one)) },
      ],
    })),
    ...(all.length ? [] : [{ label: t("You are not signed in to any accounts"), enabled: false as const }]),
  ];
  await showContextMenu(items);
}

async function pickAccount(placeholder: string): Promise<Account | undefined> {
  const items = (await accounts()).map((one) => ({ label: one.account.label, description: one.service.label, icon: "account", one }));
  if (!items.length) return void notifications.info(t("You are not signed in to any accounts."));
  return (await quickInput.pick(items, { placeholder }))?.one;
}

/** Shows which extensions use an account, to take it away from one. */
async function manage({ service, account }: Account): Promise<void> {
  const access = await accessOf(service.id);
  const extensions = access.extensions(account.id);
  if (!extensions.length) return void notifications.info(t("No extension has used the account '{0}'.", account.label));
  const chosen = await quickInput.pick(extensions.map((id) => ({ label: nameOf(id), description: id, icon: "extensions", id })), { title: t("Extensions that use '{0}'", account.label), placeholder: t("Choose one that may not use this account any more") });
  if (!chosen) return;
  await revoke(service.id, account.id, chosen.id);
  service.accessChanged(chosen.id);
}

async function signOut({ service, account }: Account): Promise<void> {
  const extensions = (await accessOf(service.id)).extensions(account.id);
  const used = extensions.length ? `\n\n${t("These extensions have used it:")}\n${extensions.map(nameOf).join("\n")}` : "";
  if ((await ask(`${t("Sign out of '{0}'?", account.label)}${used}`, "info", [t("Sign Out"), t("Cancel")])) !== 0) return;
  const sessions = (await service.sessions()).filter((session) => session.account.id === account.id);
  for (const { id } of sessions) await service.remove(id);
  await revoke(service.id, account.id);
}

export function startAccounts(): void {
  registerCommand({ id: "workbench.action.showAccountsMenu", title: t("Show Accounts Menu"), category: CATEGORY, run: showMenu });
  registerCommand({
    id: "twominal.accounts.grant",
    title: t("Answer an Extension That Asks for an Account..."),
    category: CATEGORY,
    run: () =>
      report(async () => {
        const items = wishes.peek().map((wish) => ({ label: titleOf(wish), wish }));
        if (!items.length) return void notifications.info(t("No extension asks for an account."));
        const picked = await quickInput.pick(items, { placeholder: t("Choose what to answer") });
        if (picked) await grant(picked.wish);
      }),
  });
  registerCommand({
    id: "workbench.action.manageTrustedExtensionsForAccount",
    title: t("Manage Trusted Extensions For Account"),
    category: CATEGORY,
    run: () =>
      report(async () => {
        const one = await pickAccount(t("Pick an account to manage trusted extensions for"));
        if (one) await manage(one);
      }),
  });
  registerCommand({
    id: "workbench.action.signOutOfAccount",
    title: t("Sign Out of Account..."),
    category: CATEGORY,
    run: () =>
      report(async () => {
        const one = await pickAccount(t("Pick an account to sign out of"));
        if (one) await signOut(one);
      }),
  });
}
