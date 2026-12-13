// The `authentication` namespace (SRS EXT-6).

import type * as vscode from "vscode";
import type { AccountData, HostAccounts, SessionData } from "../../protocol/accounts";
import type { Extension } from "../extension";
import type { Api, Host } from "../host";
import { Disposable, EventEmitter } from "./events";

interface Provider {
  label: string;
  extension: Extension;
  provider: vscode.AuthenticationProvider;
}

const accountData = ({ id, label }: vscode.AuthenticationSessionAccountInformation): AccountData => ({ id: String(id), label: String(label) });
const sessionData = ({ id, accessToken, idToken, account, scopes }: vscode.AuthenticationSession): SessionData => ({ id: String(id), accessToken: String(accessToken), idToken, account: accountData(account), scopes: [...(scopes ?? [])] });

/** What a service that refuses a request asks for: `WWW-Authenticate: Bearer scope="a b"`. */
export const scopesOf = (wanted: readonly string[] | vscode.AuthenticationWwwAuthenticateRequest): string[] => {
  if ("wwwAuthenticate" in wanted) return [...(wanted.fallbackScopes ?? /\bscope="([^"]*)"/i.exec(wanted.wwwAuthenticate)?.[1]?.split(/\s+/).filter(Boolean) ?? [])];
  return [...wanted];
};

export class Accounts {
  private readonly providers = new Map<string, Provider>();
  private readonly changed = new EventEmitter<{ provider: vscode.AuthenticationProviderInformation; extension?: string }>();
  /** What is asked for now. The same question gets the same answer, and the user one dialog. */
  private readonly asking = new Map<string, Promise<vscode.AuthenticationSession | undefined>>();

  constructor(private readonly host: Host) {}

  private found(id: string): Provider {
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`No authentication provider '${id}' is currently registered.`);
    return provider;
  }

  readonly service: HostAccounts = {
    sessions: async (id, scopes, account) => {
      const { extension, provider } = this.found(id);
      const sessions = (await extension.run(() => provider.getSessions(scopes, { account }))) ?? [];
      return sessions.map(sessionData).filter((session) => !account || session.account.id === account.id);
    },
    create: async (id, scopes, account) => {
      const { extension, provider } = this.found(id);
      return sessionData(await extension.run(() => provider.createSession(scopes, { account })));
    },
    remove: async (id, session) => {
      const { extension, provider } = this.found(id);
      await extension.run(() => provider.removeSession(session));
    },
    onAccessChanged: (id, label, extension) => this.changed.fire({ provider: { id, label }, extension: extension.toLowerCase() }),
  };

  private async getSession(extension: Extension, provider: string, wanted: readonly string[] | vscode.AuthenticationWwwAuthenticateRequest, options: vscode.AuthenticationGetSessionOptions = {}): Promise<vscode.AuthenticationSession | undefined> {
    const { createIfNone, forceNewSession, silent, clearSessionPreference, account } = options;
    const not = (a: string, b: string) => new Error(`Invalid combination of options. Please remove one of the following: ${a}, ${b}`);
    if (createIfNone && forceNewSession) throw not("createIfNone", "forceNewSession");
    if (createIfNone && silent) throw not("createIfNone", "silent");
    if (forceNewSession && silent) throw not("forceNewSession", "silent");
    const reason = [createIfNone, forceNewSession].find((one) => typeof one === "object" && one !== null) as vscode.AuthenticationGetSessionPresentationOptions | undefined;
    const request = { scopes: scopesOf(wanted), create: !!createIfNone, force: !!forceNewSession, silent: !!silent, clear: !!clearSessionPreference, account: account && accountData(account), detail: reason?.detail };
    const key = JSON.stringify([extension.key, provider, request]);
    let asked = this.asking.get(key);
    if (!asked) {
      asked = this.host.window.accounts.session(extension.id, provider, request).finally(() => this.asking.delete(key));
      this.asking.set(key, asked);
    }
    return asked;
  }

  private register(extension: Extension, id: string, label: string, provider: vscode.AuthenticationProvider, options?: vscode.AuthenticationProviderOptions): Disposable {
    if (this.providers.has(id)) throw new Error(`An authentication provider with id '${id}' is already registered.`);
    const { accounts } = this.host.window;
    const own = { label, extension, provider };
    this.providers.set(id, own);
    accounts.onProvider(id, label, !!options?.supportsMultipleAccounts);
    const subscription = extension.run(() =>
      provider.onDidChangeSessions(() => {
        accounts.onSessionsChanged(id);
        this.changed.fire({ provider: { id, label } });
      }),
    );
    return new Disposable(() => {
      subscription?.dispose();
      if (this.providers.get(id) !== own) return;
      this.providers.delete(id);
      accounts.onProviderGone(id);
    });
  }

  api(extension: Extension): Api["authentication"] {
    return {
      getSession: ((provider: string, scopes: readonly string[] | vscode.AuthenticationWwwAuthenticateRequest, options?: vscode.AuthenticationGetSessionOptions) => this.getSession(extension, provider, scopes, options)) as Api["authentication"]["getSession"],
      getAccounts: (provider) => this.host.window.accounts.accounts(provider),
      onDidChangeSessions: (listener, thisArgs, disposables) =>
        extension.event(this.changed.event)(({ provider, extension: only }) => (!only || only === extension.key) && listener.call(thisArgs, Object.freeze({ provider: Object.freeze(provider) })), undefined, disposables),
      registerAuthenticationProvider: (id, label, provider, options) => this.register(extension, id, label, provider, options),
    };
  }
}
