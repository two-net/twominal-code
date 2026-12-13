// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// VS Code's Git extension without its interface: what others do with its API,
// next to this app's own view (SRS EXT-6, WB-9). With the real extension, a
// real repository and the real extension host.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { executeCommand, getCommand } from "../../commands";
import { allSettings } from "../../config/schema";
import { Repository } from "../../scm/repository";
import { scm } from "../../scm/scmService";
import { sources } from "../../scm/sources";

const ROOT = join(process.cwd(), "src-tauri/resources/extensions");
const NAMES = ["git-base", "git"];
const settled = { timeout: 20_000, interval: 50 };
let home: string;
let folder: string;
let opened: TestWindow;

const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=Somebody", "-c", "user.email=somebody@example.org", ...args], { env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8" });
/** `body` has the API as `api`, and the repository as `repository`. */
const run = <T>(body: string, args?: unknown) =>
  opened.run("run", `const api = vscode.extensions.getExtension("vscode.git").exports.getAPI(1); const [repository] = api.repositories; ${body}`, args) as Promise<T>;

describe.skipIf(!NAMES.every((name) => existsSync(join(ROOT, name))))("the API of the Git extension", () => {
  beforeAll(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), "twominal-git-")));
    folder = join(home, "work");
    await writeFiles(folder, { "a.txt": "one\n", "b.txt": "b\n" });
    git("init", "--quiet", "--initial-branch=trunk");
    git("add", ".");
    git("commit", "--quiet", "--message=First");
    await writeFiles(folder, { "a.txt": "one\ntwo\n" });
    world.handlers.git_find = () => null;
    const own = await makeExtension(join(home, "extensions"), "user", { manifest: { activationEvents: ["*"] }, files: { "extension.js": RUNNER } });
    opened = await startTestWindow({ home, folder, extensions: [...(await Promise.all(NAMES.map((name) => installedIn(join(ROOT, name), { kind: "builtin" })))), await installedIn(own.path)], launch: launchHost });
    (await import("../../scm/scmContribution")).startScm();
    await vi.waitFor(() => expect(scm.state.value).toBe("noGit"), settled);
    const shown = new Repository("git", folder);
    shown.input.value = "Started here";
    scm.repositories.value = [shown];
    scm.repository.value = shown;
    await vi.waitFor(async () => expect(await run("return api.state + api.repositories.length")).toBe("initialized1"), settled);
  }, 60_000);
  afterAll(async () => {
    await opened.dispose();
    await rm(home, { recursive: true, force: true });
  });

  it("knows the repository and its changes", async () => {
    await vi.waitFor(async () => expect(await run("return repository.state.workingTreeChanges.map(({ uri }) => uri.fsPath)")).toEqual([join(folder, "a.txt")]), settled);
    expect(await run("return [repository.rootUri.fsPath, repository.state.HEAD.name, (await repository.log()).map(({ message }) => message)]")).toEqual([folder, "trunk", ["First"]]);
    expect(await run<string>("return repository.diffWithHEAD('a.txt')")).toContain("+two");
    expect(await run("return repository.show('HEAD', 'a.txt')")).toBe("one\n");
    await run("await repository.add([args])", join(folder, "a.txt"));
    expect(git("diff", "--cached", "--name-only")).toBe("a.txt\n");
  });

  it("shares the commit message with the app's view", async () => {
    const shown = scm.repository.value!;
    expect(await run("return [repository.inputBox.value, repository.ui.selected]")).toEqual(["Started here", true]);
    await run("repository.inputBox.value = 'Written by an extension'");
    await vi.waitFor(() => expect(shown.input.value).toBe("Written by an extension"), settled);
    shown.input.value = "Written by the user";
    expect(await run("return repository.inputBox.value")).toBe("Written by the user");
    scm.repository.value = undefined;
    expect(await run("return repository.ui.selected")).toBe(false);
  });

  it("has nothing to see, and leaves the app its own commands", async () => {
    expect(sources.value).toEqual([]);
    expect(allSettings().filter(({ key, hidden }) => key.startsWith("git.") && !hidden).map(({ extension }) => extension)).not.toContain("vscode.git");
    expect(getCommand("git.push")).toBeUndefined();
    // Others can still run it, and those that the app has as well.
    expect(await run("return (await vscode.commands.getCommands()).includes('git.push')")).toBe(true);
    const own = vi.spyOn(scm.repositories.value[0]!, "refresh").mockResolvedValue();
    await executeCommand("git.refresh", folder);
    expect(own).toHaveBeenCalled();
  });
});
