// The services that extensions can sign in to, and the sessions that they
// get (SRS EXT-6).

import type { HostRun } from "../../../extension-host/client/hostClient";
import type { WindowAccounts } from "../../../extension-host/protocol/accounts";
import { accountsIn, addService, serviceOf, sessionFor, sessionsChanged, type Service } from "../../accounts/accounts";
import { extensionCatalog } from "../extensionsService";

export function accountServices({ host, store }: HostRun): WindowAccounts {
  const own = new Map<string, Service & { dispose(): void }>();
  const start = (event: string) => host.extensions.activateByEvent(event);
  const remove = (id: string) => {
    own.get(id)?.dispose();
    own.delete(id);
  };
  store.add({ dispose: () => [...own.keys()].forEach(remove) });
  return {
    onProvider: (id, label, many) => {
      remove(id);
      const service: Service = {
        id,
        label,
        many,
        sessions: (scopes, account) => host.accounts.sessions(id, scopes, account),
        create: (scopes, account) => host.accounts.create(id, scopes, account),
        remove: (session) => host.accounts.remove(id, session),
        accessChanged: (extension) => host.accounts.onAccessChanged(id, label, extension),
      };
      own.set(id, Object.assign(service, addService(service)));
    },
    onProviderGone: remove,
    onSessionsChanged: (id) => {
      const service = own.get(id);
      if (service) void sessionsChanged(service);
    },
    session: async (extension, provider, request) => {
      const entry = extensionCatalog.entry(extension);
      return sessionFor({ id: extension, name: entry?.name ?? extension, builtin: entry?.builtin ?? false }, await serviceOf(provider, start), request);
    },
    accounts: async (provider) => accountsIn(await (await serviceOf(provider, start)).sessions()),
  };
}
