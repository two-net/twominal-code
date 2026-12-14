// Accounts (SRS EXT-6): extensions that can sign in to a service add it
// here, and other extensions get a session of it if the user wants that.

import { signal } from "@preact/signals";
import { t } from "../../base/l10n";
import { until } from "../../base/until";
import type { Disposable } from "../../base/event";
import type { AccountData, SessionData, SessionRequest } from "../../extension-host/protocol/accounts";
import { quickInput } from "../quickinput/quickinput";
import { ask } from "../ui/ask";
import { accessOf, allow, forgetChoice } from "./access";

/** Something to sign in to. */
export interface Service {
  id: string;
  label: string;
  /** One can have several accounts there at once. */
  many: boolean;
  sessions(scopes?: string[], account?: AccountData): Promise<SessionData[]>;
  create(scopes: string[], account?: AccountData): Promise<SessionData>;
  remove(session: string): Promise<void>;
  /** Tells an extension that it may use an account, or no longer. */
  accessChanged(extension: string): void;
}

export interface Asker {
  id: string;
  name: string;
  /** It comes with the app, so it may use every account. */
  builtin: boolean;
}

/** An extension would like a session, and did not want to disturb. */
export interface Wish {
  asker: Asker;
  service: Service;
  request: SessionRequest;
  /** There is an account; the extension may just not use it. */
  signedIn: boolean;
}

/** How long a service may take to come, once the extension that has it starts, in ms. */
const LIMIT = 10_000;

export const services = signal<readonly Service[]>([]);
export const wishes = signal<readonly Wish[]>([]);

export function addService(service: Service): Disposable {
  services.value = [...services.peek(), service];
  return {
    dispose: () => {
      services.value = services.peek().filter((one) => one !== service);
      wishes.value = wishes.peek().filter((wish) => wish.service !== service);
    },
  };
}

/** Each account once. */
export const accountsIn = (sessions: readonly SessionData[]): AccountData[] => [...new Map(sessions.map(({ account }) => [account.id, account])).values()];

/** `start`: starts the extension that has the service. */
export async function serviceOf(id: string, start: (event: string) => Promise<void>): Promise<Service> {
  const find = () => services.peek().find((service) => service.id === id);
  if (!find()) await start(`onAuthenticationRequest:${id}`);
  const found = await until(find, LIMIT);
  if (!found) throw new Error(t("No authentication provider '{0}' is currently registered.", id));
  return found;
}

const DENIED = t("User did not consent to login.");
const same = (a: Wish, b: Wish) => a.service === b.service && a.asker.id === b.asker.id && a.request.scopes.join(" ") === b.request.scopes.join(" ");
const dropWish = (wish: Wish) => (wishes.value = wishes.peek().filter((one) => !same(one, wish)));

async function askUser(text: string, yes: string, no: string, detail?: string): Promise<void> {
  if ((await ask(detail ? `${text}\n\n${detail}` : text, "info", [yes, no])) !== 0) throw new Error(DENIED);
}

async function signIn({ asker, service, request }: Omit<Wish, "signedIn">): Promise<SessionData> {
  const session = await service.create(request.scopes, request.account);
  await allow(service.id, session.account.id, asker.id);
  dropWish({ asker, service, request, signedIn: false });
  return session;
}

/** The user says which account the extension gets, or signs in to another. */
async function choose(asked: Omit<Wish, "signedIn">, sessions: readonly SessionData[]): Promise<SessionData> {
  const { asker, service, request } = asked;
  const other = { label: t("Sign in to another account"), session: undefined as SessionData | undefined };
  const items = accountsIn(sessions).map((account) => ({ label: account.label, icon: "account", session: sessions.find((session) => session.account.id === account.id) as SessionData | undefined }));
  const chosen = await quickInput.pick([...items, other], { title: t("Select an account for '{0}' to use", asker.name), placeholder: [t("The extension '{0}' wants to access a {1} account", asker.name, service.label), request.detail].filter(Boolean).join(". ") });
  if (!chosen) throw new Error(DENIED);
  if (!chosen.session) return signIn(asked);
  return give(asked, chosen.session);
}

async function give({ asker, service, request }: Omit<Wish, "signedIn">, session: SessionData): Promise<SessionData> {
  await allow(service.id, session.account.id, asker.id);
  dropWish({ asker, service, request, signedIn: true });
  return session;
}

/** Asks the user for a session: to sign in, or to let the extension use an account that is there. */
async function askFor(asked: Omit<Wish, "signedIn">, sessions: readonly SessionData[]): Promise<SessionData> {
  const { asker, service, request } = asked;
  const [only] = sessions;
  if (!only) {
    await askUser(t("The extension '{0}' wants to sign in using {1}.", asker.name, service.label), t("Allow"), t("Cancel"), request.detail);
    return signIn(asked);
  }
  if (!request.account && (service.many || accountsIn(sessions).length > 1)) return choose(asked, sessions);
  await askUser(t("The extension '{0}' wants to access the {1} account '{2}'.", asker.name, service.label, only.account.label), t("Allow"), t("Deny"), request.detail);
  return give(asked, only);
}

/** A session for an extension. None, if nothing is to be asked and there is none that it may use. */
export async function sessionFor(asker: Asker, service: Service, request: SessionRequest): Promise<SessionData | undefined> {
  const asked = { asker, service, request };
  if (request.clear) await forgetChoice(service.id, asker.id);
  const sessions = await service.sessions(request.scopes, request.account);
  if (request.force) {
    await askUser(sessions.length ? t("The extension '{0}' wants you to sign in again using {1}.", asker.name, service.label) : t("The extension '{0}' wants to sign in using {1}.", asker.name, service.label), t("Allow"), t("Cancel"), request.detail);
    return signIn(asked);
  }
  const access = await accessOf(service.id);
  const usable = sessions.filter(({ account }) => asker.builtin || access.allowed(asker.id, account.id));
  const preferred = access.preferred(asker.id);
  const found = usable.find(({ account }) => account.id === preferred) ?? usable[0];
  // Once the choice is forgotten, the user makes it again, if there is one to make.
  if (found && !(request.clear && request.create && service.many)) return found;
  if (request.create) return askFor(asked, sessions);
  if (!request.silent) {
    const wish = { ...asked, signedIn: sessions.length > 0 };
    wishes.value = [...wishes.peek().filter((one) => !same(one, wish)), wish];
  }
  return undefined;
}

/** The user grants a wish, from the menu. */
export async function grant({ asker, service, request }: Wish): Promise<void> {
  const asked = { asker, service, request };
  const sessions = await service.sessions(request.scopes, request.account);
  if (sessions.length) await askFor(asked, sessions);
  else await signIn(asked);
  // It was told that there is none, and asks again now.
  service.accessChanged(asker.id);
}

/** The sessions of a service are others now, which may have granted a wish. */
export async function sessionsChanged(service: Service): Promise<void> {
  const open = wishes.peek().filter((wish) => wish.service === service);
  if (!open.length) return;
  const access = await accessOf(service.id);
  for (const wish of open) {
    const sessions = await service.sessions(wish.request.scopes, wish.request.account);
    if (sessions.some(({ account }) => wish.asker.builtin || access.allowed(wish.asker.id, account.id))) dropWish(wish);
    else if (wish.signedIn !== sessions.length > 0) wishes.value = wishes.peek().map((one) => (one === wish ? { ...wish, signedIn: !wish.signedIn } : one));
  }
}
