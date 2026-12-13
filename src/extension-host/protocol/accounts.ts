// Sign-ins (SRS EXT-6): some extensions know how to sign in to a service,
// and others ask for the sessions there. The window stands between them, as
// the user decides who gets which account.

import type { Token } from "./rpc";
import type { UriLike } from "./services";

export interface AccountData {
  id: string;
  label: string;
}

export interface SessionData {
  id: string;
  accessToken: string;
  idToken?: string;
  account: AccountData;
  scopes: string[];
}

export interface SessionRequest {
  scopes: string[];
  /** Asks the user to sign in if there is no session. */
  create: boolean;
  /** Asks again, even if there is one. */
  force: boolean;
  /** Does not show in the menu either that a sign-in is wanted. */
  silent: boolean;
  /** Forgets which account the extension had. */
  clear: boolean;
  account?: AccountData;
  /** Why, in the extension's words. */
  detail?: string;
}

export interface HostAccounts {
  /** Those with all of these scopes. Undefined: all there are. */
  sessions(provider: string, scopes: string[] | undefined, account?: AccountData): Promise<SessionData[]>;
  create(provider: string, scopes: string[], account?: AccountData): Promise<SessionData>;
  remove(provider: string, session: string): Promise<void>;
  /** An extension may use an account now, or no longer. */
  onAccessChanged(provider: string, label: string, extension: string): void;
}

export interface WindowAccounts {
  onProvider(id: string, label: string, many: boolean): void;
  onProviderGone(id: string): void;
  onSessionsChanged(provider: string): void;
  /** A session that the extension may use. Fails if the user does not want that. */
  session(extension: string, provider: string, request: SessionRequest, token?: Token): Promise<SessionData | undefined>;
  accounts(provider: string): Promise<AccountData[]>;
}

/** Links to the app that name an extension: `twominal-code://publisher.name/…`. */
export interface HostLinks {
  /** Starts the extension if need be. */
  open(extension: string, uri: UriLike): Promise<void>;
}
