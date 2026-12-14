// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Sign-ins and links to the app (SRS EXT-6) with the real extension host:
// one extension signs in to a service, others ask for its sessions.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder, temporaryFolder } from "../../../temporary.node";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { monaco } from "../../../editor-core/monaco";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { services, wishes } from "../../accounts/accounts";
import { startAccounts } from "../../accounts/accountsContribution";
import { executeCommand } from "../../commands";
import { configuration } from "../../config/configuration";
import { editors, inputPath } from "../../editor/editors";
import { openLink } from "../../links/links";
import { notificationList } from "../../notifications/notifications";
import { currentQuickInput, type QuickPickItem } from "../../quickinput/quickinput";

let home: string;
let folder: string;
let opened: TestWindow;
/** Runs something in the extension that asks, or in another. */
const ext = async <T = unknown>(body: string, command = "run"): Promise<T> => JSON.parse((await opened.run(command, `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, home })) as string) as T;
const settled = { timeout: 20_000, interval: 20 };
const kept = async () => JSON.parse(await readFile(join(home, "data", "accounts.json"), "utf8")) as { allowed: object; preferred: object };
const asked = () => world.dialogs.splice(0).map((dialog) => String((dialog as { message: string }).message));
const choose = async (label: string) => {
  const items = await vi.waitFor(() => {
    const all: readonly QuickPickItem[] = currentQuickInput.value?.items.value ?? [];
    if (!all.some((item) => item.label === label)) throw new Error(`Only ${all.map((item) => item.label).join(", ")}`);
    return all;
  }, settled);
  currentQuickInput.value!.onAccept!(items.find((item) => item.label === label)!, { sideways: false } as never);
  return items.map((item) => item.label);
};
const menu = async () => {
  world.menu = [];
  await executeCommand("workbench.action.showAccountsMenu");
  return world.menu;
};

/** Signs in to a "toy" service, as one user after the other. */
const SERVICE = `
  const vscode = require("vscode");
  exports.activate = (context) => {
    const changed = new vscode.EventEmitter();
    let sessions = [];
    let count = 0;
    let made = 0;
    const has = (session, scopes) => !scopes || scopes.every((scope) => session.scopes.includes(scope));
    const signIn = (scopes, account) => {
      const name = account?.label ?? ["ann", "bob", "cleo"][count++];
      const session = { id: "s" + ++made + scopes.join(), accessToken: "secret of " + name, account: { id: "#" + name, label: name }, scopes };
      sessions.push(session);
      changed.fire({ added: [session], removed: [], changed: [] });
      return session;
    };
    context.subscriptions.push(vscode.authentication.registerAuthenticationProvider("toy", "Toy", {
      onDidChangeSessions: changed.event,
      getSessions: async (scopes, { account }) => sessions.filter((one) => has(one, scopes) && (!account || one.account.id === account.id)),
      createSession: async (scopes, { account }) => { if (scopes.includes("closed")) throw new Error("The service is closed."); return signIn(scopes, account); },
      removeSession: async (id) => { const removed = sessions.filter((one) => one.id === id); sessions = sessions.filter((one) => one.id !== id); changed.fire({ added: [], removed, changed: [] }); },
    }, { supportsMultipleAccounts: true }));
    vscode.commands.registerCommand("service.run", (body, args) => new Function("vscode", "signIn", "args", "return (async () => {" + body + "})()")(vscode, signIn, args));
  };`;

beforeAll(async () => {
  home = await temporaryFolder("accounts");
  folder = join(home, "work");
  await writeFiles(folder, { "a b.txt": "one\ntwo\n" });
  const extensions = join(home, "extensions");
  const paths = await Promise.all([
    makeExtension(extensions, "asker", { manifest: { displayName: "Asker", activationEvents: ["*"] }, files: { "extension.js": RUNNER } }),
    makeExtension(extensions, "other", { manifest: { displayName: "Other", activationEvents: ["*"] }, files: { "extension.js": RUNNER.replace('"run"', '"other.run"') } }),
    makeExtension(extensions, "service", { manifest: { displayName: "Service", activationEvents: ["onAuthenticationRequest:toy"], contributes: { authentication: [{ id: "toy", label: "Toy" }] } }, files: { "extension.js": SERVICE } }),
    makeExtension(extensions, "linked", {
      manifest: { displayName: "Linked", activationEvents: ["onUri"] },
      files: { "extension.js": `const vscode = require("vscode"); const got = []; exports.activate = () => { vscode.commands.registerCommand("linked.got", () => got.splice(0)); setTimeout(() => vscode.window.registerUriHandler({ handleUri: (uri) => { got.push(uri.toString()); } }), 50); };` },
    }),
  ]);
  opened = await startTestWindow({ home, folder, extensions: await Promise.all(paths.map(({ path }) => installedIn(path))), launch: launchHost });
  startAccounts();
  await vi.waitFor(() => ext("vscode.authentication.onDidChangeSessions(({ provider }) => seen.push(provider))"), settled);
}, 60_000);
afterAll(async () => {
  await opened?.dispose();
  await removeFolder(home);
});
beforeEach(async () => {
  world.answers = [];
  world.dialogs = [];
  await ext("seen.length = 0");
});

describe("an extension that wants a session", () => {
  it("is told that there is none, and the menu shows what it wants", async () => {
    expect(await ext(`return vscode.authentication.getSession("toy", ["read"], { silent: true })`)).toBeNull();
    expect(wishes.value).toEqual([]);
    expect(await ext(`return vscode.authentication.getSession("toy", ["read"])`)).toBeNull();
    expect(asked()).toEqual([]);
    expect((await menu()).map(({ text }) => text)).toEqual(["Sign in with Toy to use Asker (1)", "You are not signed in to any accounts"]);
    world.menu[0]!.choose();
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual([{ id: "toy", label: "Toy" }, { id: "toy", label: "Toy" }]), settled);
    expect(wishes.value).toEqual([]);
    expect(await ext(`return vscode.authentication.getSession("toy", ["read"])`)).toEqual({ id: "s1read", accessToken: "secret of ann", account: { id: "#ann", label: "ann" }, scopes: ["read"] });
    expect(await kept()).toEqual({ allowed: { toy: { "#ann": ["test.asker"] } }, preferred: { "test.asker": { toy: "#ann" } } });
  });

  it("gets another's account only if the user says so", async () => {
    const get = (options: string) => ext(`return vscode.authentication.getSession("toy", ["read"], ${options}).then((one) => one && one.accessToken, (error) => error.message)`, "other.run");
    expect(await get("{}")).toBeNull();
    expect(wishes.value).toMatchObject([{ signedIn: true, asker: { name: "Other" } }]);
    const picking = get(`{ createIfNone: { detail: "To read" } }`);
    expect(await choose("ann")).toEqual(["ann", "Sign in to another account"]);
    expect(await picking).toBe("secret of ann");
    expect(wishes.value).toEqual([]);

    // It wants another one, for which the user signs in.
    const again = get("{ createIfNone: true, clearSessionPreference: true }");
    await choose("Sign in to another account");
    expect(await again).toBe("secret of bob");
    expect(await get("{}")).toBe("secret of bob");
    expect(await ext(`return vscode.authentication.getAccounts("toy")`)).toEqual([{ id: "#ann", label: "ann" }, { id: "#bob", label: "bob" }]);
    // The first one still has the same.
    expect(await ext(`return (await vscode.authentication.getSession("toy", ["read"])).account.label`)).toBe("ann");
  });

  it("asks once, and hears a no", async () => {
    const twice = `const get = () => vscode.authentication.getSession("toy", ["write"], { createIfNone: { detail: "To write" } }).then(() => "yes", (error) => error.message); return Promise.all([get(), get()]);`;
    world.answers = ["Cancel"];
    expect(await ext(twice)).toEqual(["User did not consent to login.", "User did not consent to login."]);
    expect(asked()).toEqual(["The extension 'Asker' wants to sign in using Toy.\n\nTo write"]);

    const ann = `{ id: "#ann", label: "ann" }`;
    world.answers = ["Allow"];
    expect(await ext(`return (await vscode.authentication.getSession("toy", ["read"], { forceNewSession: true, account: ${ann} })).account.label`)).toBe("ann");
    expect(asked()).toEqual(["The extension 'Asker' wants you to sign in again using Toy."]);
    world.answers = ["Allow"];
    expect(await ext(`return vscode.authentication.getSession("toy", ["closed"], { createIfNone: true }).catch((error) => error.message)`)).toBe("The service is closed.");
    expect(await ext(`return vscode.authentication.getSession("toy", [], { createIfNone: true, silent: true }).catch((error) => error.message)`)).toContain("Please remove one of the following: createIfNone, silent");
    // What a service asks for when it refuses.
    world.answers = ["Cancel"];
    await ext(`return vscode.authentication.getSession("toy", { wwwAuthenticate: 'Bearer realm="x", scope="admin all"' })`);
    expect(wishes.value.at(-1)!.request.scopes).toEqual(["admin", "all"]);
  });

  it("loses the account when the user signs out or takes it away", async () => {
    expect((await menu()).map(({ text }) => text).slice(-2)).toEqual(["ann (Toy)", "bob (Toy)"]);
    const taking = executeCommand("workbench.action.manageTrustedExtensionsForAccount");
    await choose("bob");
    await choose("Other");
    await taking;
    await vi.waitFor(async () => expect(await ext(`return vscode.authentication.getSession("toy", ["read"], { silent: true }).then((one) => one.account.label)`, "other.run")).toBe("ann"), settled);

    world.answers = ["Sign Out"];
    const leaving = executeCommand("workbench.action.signOutOfAccount");
    await choose("ann");
    await leaving;
    expect(asked()).toEqual(["Sign out of 'ann'?\n\nThese extensions have used it:\nAsker\nOther"]);
    expect(await ext(`return vscode.authentication.getSession("toy", ["read"], { silent: true })`)).toBeNull();
    expect(await ext(`return vscode.authentication.getAccounts("toy")`)).toEqual([{ id: "#bob", label: "bob" }]);
    expect(await kept()).toMatchObject({ allowed: { toy: {} }, preferred: { "test.asker": {}, "test.other": {} } });
  });

  it("may have a service of its own, once", async () => {
    expect(await ext(`
      const provider = { onDidChangeSessions: new vscode.EventEmitter().event, getSessions: async () => [], createSession: async () => undefined, removeSession: async () => undefined };
      try { vscode.authentication.registerAuthenticationProvider("toy", "Again", provider); } catch (error) { seen.push(error.message); }
      const own = vscode.authentication.registerAuthenticationProvider("own", "Own", provider);
      seen.push(await vscode.authentication.getAccounts("own"));
      own.dispose();
      return seen;`)).toEqual(["An authentication provider with id 'toy' is already registered.", []]);
    await vi.waitFor(() => expect(services.value.map(({ id }) => id)).toEqual(["toy"]), settled);
  });
});

describe("a link to the app", () => {
  const got = () => opened.run("linked.got") as Promise<string[]>;
  it("goes to the extension that it names, once the user agrees", async () => {
    expect(await ext(`return (await vscode.env.asExternalUri(vscode.Uri.parse(vscode.env.uriScheme + "://test.linked/did?a=b"))).toString(true)`)).toBe("twominal-code://test.linked/did?a=b&windowId=main");
    expect(await ext(`return (await vscode.env.asExternalUri(vscode.Uri.parse("http://localhost:80/x"))).toString()`)).toBe("http://localhost:80/x");
    world.answers = ["No"];
    const link = "twominal-code://test.linked/did?code=1%202";
    await openLink(link);
    // "Open and Don't Ask Again" is the second.
    expect(asked()).toEqual(["Allow the extension 'Linked' to open this link?\n\ntwominal-code://test.linked/did?code=1 2"]);
    expect(configuration.get("extensions.confirmedUriHandlerExtensionIds")).toEqual(["test.linked"]);
    await openLink(`${link}&x`);
    expect(asked()).toEqual([]);
    expect(await got()).toEqual(["twominal-code://test.linked/did?code%3D1%202", "twominal-code://test.linked/did?code%3D1%202%26x"]);
  });

  it("may be for nobody", async () => {
    await openLink("twominal-code://who.knows/x?secret");
    expect(notificationList.value.at(-1)!.message).toBe("A link is for the extension 'who.knows', which is not installed or is turned off.");
    for (const [link, why] of [["https://example.org", "it is for another app."], ["twominal-code://nobody/x", "it names no extension."], ["twominal-code://test.asker/x", undefined]] as const) {
      if (!why) continue;
      await openLink(link);
      expect(notificationList.value.at(-1)!.message).toBe(`A link could not be opened: ${why}`);
    }
    world.answers = ["Cancel"];
    await openLink("twominal-code://test.linked.more/x");
    expect(notificationList.value.at(-1)!.message).toContain("test.linked.more");
  });

  it("opens a file at a place", async () => {
    world.answers = ["Cancel", "Open"];
    const link = `twominal-code://file${monaco.Uri.file(folder).path}/a%20b.txt:2:1`;
    await openLink(link);
    expect(editors.activeInput).toBeUndefined();
    await openLink(link);
    expect(asked()[0]).toContain(join(folder, "a b.txt"));
    expect(inputPath(editors.activeInput!)).toBe(join(folder, "a b.txt"));
  });
});
