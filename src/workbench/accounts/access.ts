// Which extension may use which account (SRS EXT-6), in
// `<data>/accounts.json`. What signs in somewhere is not here: that is the
// extensions' own, and in their secrets.

import { join } from "../../base/paths";
import { readTextFile, writeTextFile } from "../../platform/ipc";
import { product } from "../product";

interface Kept {
  /** By service and account: the extensions that may use it, in lower case. */
  allowed: Record<string, Record<string, string[]>>;
  /** By extension and service: the account that the extension had last. */
  preferred: Record<string, Record<string, string>>;
}

const file = () => join(product.paths.dataDir, "accounts.json");

/** Read each time: another window may have changed it. */
async function read(): Promise<Kept> {
  const text = await readTextFile(file());
  return { allowed: {}, preferred: {}, ...(text === undefined ? {} : (JSON.parse(text) as Partial<Kept>)) };
}

let last: Promise<unknown> = Promise.resolve();
function change(what: (kept: Kept) => void): Promise<void> {
  const done = last.then(async () => {
    const kept = await read();
    what(kept);
    await writeTextFile(file(), `${JSON.stringify(kept, null, 2)}\n`);
  });
  last = done.catch(() => undefined);
  return done;
}

export async function accessOf(service: string): Promise<{ allowed(extension: string, account: string): boolean; preferred(extension: string): string | undefined; extensions(account: string): string[] }> {
  await last;
  const { allowed, preferred } = await read();
  const extensions = (account: string) => allowed[service]?.[account] ?? [];
  return { extensions, allowed: (extension, account) => extensions(account).includes(extension.toLowerCase()), preferred: (extension) => preferred[extension.toLowerCase()]?.[service] };
}

/** The extension may use the account, and has it from now on. */
export function allow(service: string, account: string, extension: string): Promise<void> {
  const key = extension.toLowerCase();
  return change(({ allowed, preferred }) => {
    const accounts = (allowed[service] ??= {});
    accounts[account] = [...new Set([...(accounts[account] ?? []), key])].sort();
    (preferred[key] ??= {})[service] = account;
  });
}

/** Without an extension: none of them may use it any more. */
export function revoke(service: string, account: string, extension?: string): Promise<void> {
  const key = extension?.toLowerCase();
  return change(({ allowed, preferred }) => {
    const left = key === undefined ? [] : (allowed[service]?.[account] ?? []).filter((one) => one !== key);
    if (left.length) allowed[service]![account] = left;
    else delete allowed[service]?.[account];
    for (const [one, services] of Object.entries(preferred)) if ((key === undefined || one === key) && services[service] === account) delete services[service];
  });
}

export const forgetChoice = (service: string, extension: string): Promise<void> => change(({ preferred }) => void delete preferred[extension.toLowerCase()]?.[service]);
