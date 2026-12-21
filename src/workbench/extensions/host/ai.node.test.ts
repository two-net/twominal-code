// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Extensions and AI (SRS EXT-15) with the real extension host and a real
// agent process: language models, tools, tool servers and participants.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { h, render } from "preact";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder, temporaryFolder } from "../../../temporary.node";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { ipc, openLaneTokens } from "../../../agent-host/testing/platform.node";
import { textFiles } from "../../../editor-core/textFiles";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import type { AgentSession, PendingRequest } from "../../../agent-host/session";
import { agentHost, shownThread, showThread } from "../../agents/agentsService";
import { startAgents } from "../../agents/agentsContribution";
import { AnswerBar } from "../../agents/AnswerBar";
import { draftOf } from "../../agents/Composer";
import { chooseTools, extensionServers } from "../../agents/extensionAi";
import { agentOfParticipant, earlierTurns, extrasOf } from "../../agents/participants";
import { executeCommand } from "../../commands";
import { configuration } from "../../config/configuration";
import { currentQuickInput, type QuickPickItem } from "../../quickinput/quickinput";
import { startScm } from "../../scm/scmContribution";
import { scm } from "../../scm/scmService";
import { manageModelAccess } from "./ai";

const agent = join(__dirname, "../../../agent-host/testing/scriptedAgent.mjs");
let home: string;
let folder: string;
let opened: TestWindow;
const ext = async <T = unknown>(body: string, args: object = {}, command = "run"): Promise<T> => JSON.parse((await opened.run(command, `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, home, ...args })) as string) as T;
const settled = { timeout: 20_000, interval: 20 };
const asked = () => world.dialogs.splice(0).map((dialog) => String((dialog as { message: string }).message));

/** Asks a model, and says what came. */
const ASK = `
  const [model] = await vscode.lm.selectChatModels({ vendor: "twominal" });
  const ask = async (messages, options, token) => {
    const response = await model.sendRequest(messages, options, token);
    const parts = [];
    for await (const part of response.stream) parts.push(part);
    return parts;
  };
  const textOf = (parts) => parts.map((part) => part.value ?? "[" + part.name + "]").join("");
  const user = vscode.LanguageModelChatMessage.User;
`;

const TOOLS = `
  const vscode = require("vscode");
  const used = [];
  exports.activate = (context) => {
    const text = (value) => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(value)]);
    context.subscriptions.push(
      vscode.lm.registerTool("toy_count", {
        invoke: async ({ input }) => { used.push(input); return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart("There are 42."), vscode.LanguageModelDataPart.image(new Uint8Array([1, 2, 3]), "image/png"), vscode.LanguageModelDataPart.json({ a: 1 })]); },
        prepareInvocation: async ({ input }) => ({ invocationMessage: "Counting " + input.of }),
      }),
      vscode.lm.registerTool("toy_drop", {
        invoke: async ({ input }) => { if (input.fail) throw new Error("Nothing to drop."); used.push("dropped"); return text("Gone."); },
        prepareInvocation: async () => ({ confirmationMessages: { title: "Drop it?", message: new vscode.MarkdownString("It is **gone** then.") } }),
      }),
      vscode.lm.registerTool("toy_edit", {
        invoke: async ({ input }) => {
          const at = (name) => vscode.Uri.file(input.folder + "/" + name);
          if (input.typed) return text(String(await vscode.window.activeTextEditor.edit((edit) => edit.insert(new vscode.Position(0, 0), input.typed))));
          const edit = new vscode.WorkspaceEdit();
          if (input.gone) edit.deleteFile(at(input.gone));
          if (input.moved) edit.renameFile(at(input.moved[0]), at(input.moved[1]));
          for (const [name, line] of input.lines ?? []) edit.insert(vscode.Uri.file(input.folder + "/" + name), new vscode.Position(0, 0), line + "\\n");
          if (input.made) edit.createFile(vscode.Uri.file(input.folder + "/" + input.made), { contents: Buffer.from("made\\n") });
          return text(String(await vscode.workspace.applyEdit(edit)));
        },
      }),
      vscode.lm.registerMcpServerDefinitionProvider("toy.servers", {
        provideMcpServerDefinitions: async () => [new vscode.McpStdioServerDefinition("Toy Server", "toy", ["--mcp"], { A: "1", B: 2, C: null }), new vscode.McpHttpServerDefinition("Toy Server", vscode.Uri.parse("https://example.com/mcp"), { X: "y" })],
        resolveMcpServerDefinition: async (server) => { if (server.command) { server.args.push("--resolved"); server.cwd = vscode.Uri.file("/some/where"); } return server; },
      }),
      vscode.commands.registerCommand("tools.used", () => used.splice(0)),
    );
  };`;

const PARTICIPANT = `
  const vscode = require("vscode");
  exports.activate = (context) => {
    const rated = [];
    const participant = vscode.chat.createChatParticipant("toy.guide", async (request, { history }, stream, token) => {
      const { prompt, command, references, model } = request;
      if (prompt === "fail") throw new Error("The guide is lost.");
      if (prompt.startsWith("edit ")) { const edit = new vscode.WorkspaceEdit(); edit.insert(vscode.Uri.file(prompt.slice(5)), new vscode.Position(0, 0), "guided\\n"); stream.markdown(String(await vscode.workspace.applyEdit(edit))); return {}; }
      if (prompt === "wrong") return { errorDetails: { message: "The guide does not know." } };
      if (prompt === "wait") return new Promise((done) => token.onCancellationRequested(() => done({})));
      if (prompt === "history") { stream.markdown(history.map((turn) => turn instanceof vscode.ChatRequestTurn ? "Q:" + (turn.command ? "/" + turn.command + " " : "") + turn.prompt : "A:" + turn.response.map((part) => part.value.value ?? "?").join("")).join("|")); return {}; }
      if (prompt === "model") { const response = await model.sendRequest([vscode.LanguageModelChatMessage.User("say from " + model.id)], {}, token); for await (const text of response.text) stream.markdown(text); return {}; }
      if (prompt === "tool") { const result = await vscode.lm.invokeTool("toy_drop", { input: { of: "it" }, toolInvocationToken: request.toolInvocationToken }, token); stream.markdown(result.content[0].value); return {}; }
      stream.progress("Looking around");
      stream.markdown("You said ");
      stream.markdown(new vscode.MarkdownString("**" + prompt + "**" + (command ? " to " + command : "")));
      for (const { id, value } of references) stream.markdown(" [" + id + " " + (value.uri ? value.uri.path.split("/").pop() + ":" + value.range.start.line + "-" + value.range.end.line : value.path ? value.path.split("/").pop() : value) + "]");
      stream.anchor(new vscode.Location(vscode.Uri.file("/x/a b.ts"), new vscode.Position(4, 0)), "there");
      stream.reference(vscode.Uri.file("/x/b.ts"));
      stream.filetree([{ name: "src", children: [{ name: "c.ts" }] }], vscode.Uri.file("/x"));
      stream.button({ command: "guide.do", title: "Do It", arguments: [vscode.Uri.file("/x/b.ts")] });
      return { metadata: { prompt } };
    });
    participant.followupProvider = { provideFollowups: ({ metadata }) => metadata ? [{ prompt: "more of " + metadata.prompt, label: "More", command: "explain" }] : [] };
    participant.onDidReceiveFeedback(({ result, kind }) => rated.push([result.metadata.prompt, kind]));
    const done = [];
    context.subscriptions.push(participant, vscode.commands.registerCommand("guide.do", (uri) => done.push(uri instanceof vscode.Uri)), vscode.commands.registerCommand("guide.seen", () => ({ rated, done })));
  };`;

const tool = (name: string, more: object = {}) => ({ name, displayName: `Toy ${name.slice(4)}`, modelDescription: `Does ${name}`, inputSchema: { type: "object", properties: { of: { type: "string" } } }, tags: ["toy"], ...more });

beforeAll(async () => {
  home = await temporaryFolder("ai");
  folder = join(home, "work");
  await writeFiles(folder, { "a.txt": "one\ntwo\n" });
  type Channel = { onmessage(event: unknown): void };
  type Args<T> = { args: T };
  Object.assign(world.handlers, {
    agent_start: ({ args }: Args<{ launch: never; events: Channel }>) => ipc.agentStart(args.launch, (event) => args.events.onmessage(event)),
    agent_send: ({ args }: Args<{ id: number; message: string }>) => ipc.agentSend(args.id, args.message),
    agent_stop: ({ args }: Args<{ id: number }>) => ipc.agentStop(args.id),
    agents_installed: () => [],
    lane_tools_open: ({ args }: Args<{ token: string; events: Channel }>) => ipc.laneToolsOpen(args.token, (event) => args.events.onmessage(event)),
    lane_tools_send: ({ args }: Args<{ connection: number; message: string }>) => ipc.laneToolsSend(args.connection, args.message),
    lane_tools_close: ({ args }: Args<{ token: string }>) => ipc.laneToolsClose(args.token),
    fs_realpath: ({ args }: Args<{ paths: string[] }>) => ipc.realPaths(args.paths),
    transcript_list: () => [],
    transcript_read: () => "",
  });
  const extensions = join(home, "extensions");
  const paths = await Promise.all([
    makeExtension(extensions, "asker", { manifest: { displayName: "Asker", activationEvents: ["*"] }, files: { "extension.js": RUNNER } }),
    makeExtension(extensions, "models", {
      manifest: { displayName: "Models", activationEvents: [], contributes: { languageModelChatProviders: [{ vendor: "toys", displayName: "Toys" }] } },
      files: {
        "extension.js": `const vscode = require("vscode"); exports.activate = () => { vscode.lm.registerLanguageModelChatProvider("toys", {
          provideLanguageModelChatInformation: async () => [{ id: "echo", name: "Echo", family: "echo", version: "1", maxInputTokens: 100, maxOutputTokens: 100, capabilities: {} }],
          provideLanguageModelChatResponse: async (model, messages, options, progress, token) => { if (messages.at(-1).content[0].value === "never") return new Promise((_, fail) => token.onCancellationRequested(() => fail(vscode.LanguageModelError.Blocked("no more")))); for (const part of messages.at(-1).content) progress.report(new vscode.LanguageModelTextPart(part.value.toUpperCase())); if (options.tools.length) progress.report(new vscode.LanguageModelToolCallPart("1", options.tools[0].name, { a: 1 })); },
          provideTokenCount: async (model, text) => (typeof text === "string" ? text : text.content[0].value).split(" ").length,
        }); };`,
      },
    }),
    makeExtension(extensions, "tools", {
      manifest: { displayName: "Toys", activationEvents: [], contributes: { languageModelTools: [tool("toy_count"), tool("toy_drop"), tool("toy_edit"), tool("toy_hidden", { when: "toyKey" }), { name: "not good" }], mcpServerDefinitionProviders: [{ id: "toy.servers", label: "Toys" }] } },
      files: { "extension.js": TOOLS },
    }),
    makeExtension(extensions, "guide", {
      manifest: { displayName: "Guide", activationEvents: [], contributes: { chatParticipants: [{ id: "toy.guide", name: "guide", fullName: "The Guide", description: "Knows the way", commands: [{ name: "explain", description: "Explains", sampleRequest: "this" }, { name: "never", description: "", when: "toyKey" }] }] } },
      files: { "extension.js": PARTICIPANT },
    }),
  ]);
  opened = await startTestWindow({
    home,
    folder,
    extensions: await Promise.all(paths.map(({ path }) => installedIn(path))),
    settings: { "twominal.agents.servers": { scripted: { name: "Scripted", command: process.execPath, args: [agent], askMode: "ask" }, wild: { name: "Wild", command: "wild" } } },
    launch: launchHost,
  });
  startAgents();
  // Agents wait until it is known whether there is a Git.
  startScm();
  await vi.waitFor(() => expect(scm.state.value).toBe("noGit"), settled);
  await vi.waitFor(() => ext("return 1"), settled);
}, 60_000);
afterAll(async () => {
  await agentHost().stop();
  await opened?.dispose();
  await removeFolder(home);
});
beforeEach(() => {
  asked();
  world.answers = [];
});

const of = (thread: AgentSession, type: string) => thread.transcript.items.map(({ entry }) => entry.peek()).filter((entry) => entry.type === type) as never[];
const said = (thread: AgentSession) => (of(thread, "agent") as { parts: { text: string }[] }[]).flatMap(({ parts }) => parts.map(({ text }) => text)).join("");
async function say(thread: AgentSession, ...parts: (string | { type: "link" | "resource"; uri: string; name?: string; text?: string })[]): Promise<PendingRequest | undefined> {
  const before = of(thread, "turn").length;
  expect(await thread.submit(parts.map((part) => (typeof part === "string" ? { type: "text", text: part } : part)) as never)).toBe("sent");
  await vi.waitFor(() => expect(thread.pending.value.length > 0 || of(thread, "turn").length > before).toBe(true), settled);
  return thread.pending.value[0];
}

describe("language models (EXT-15)", () => {
  it("are the agents that can be made to ask, and those of extensions", async () => {
    await vi.waitFor(async () => expect(await ext("return (await vscode.lm.selectChatModels()).map(({ vendor, id, family, name }) => [vendor, id, family, name])")).toEqual([["twominal", "scripted", "scripted", "Scripted"], ["toys", "echo", "echo", "Echo"]]), settled);
    expect(await ext("return (await vscode.lm.selectChatModels({ vendor: 'copilot' })).length")).toBe(0);
  });

  it("are asked only once the user allows it", async () => {
    const access = "context.languageModelAccessInformation.canSendRequest(model)";
    world.answers = ["Don't Allow"];
    expect(await ext(`${ASK} const before = ${access}; try { await ask([user("say hi")], { justification: "To greet you." }); } catch (error) { return [before ?? "unknown", error instanceof vscode.LanguageModelError, error.code, ${access}]; }`)).toEqual(["unknown", true, "NoPermissions", false]);
    const [question, ...more] = asked();
    expect(question).toContain("“Asker” wants to use your agents");
    expect(question).toContain("To greet you.");
    expect(more).toEqual([]);

    // Refused for this window, until the user says otherwise.
    const managing = manageModelAccess();
    const session = await vi.waitFor(() => currentQuickInput.value ?? Promise.reject(new Error("not open")), settled);
    expect(session.items.value.map(({ label }) => label)).toEqual(["Asker"]);
    session.checked!.value = new Set(session.items.value);
    session.onAccept(undefined, { sideways: false });
    await managing;
    await vi.waitFor(async () => expect(await ext(`${ASK} return ${access}`)).toBe(true), settled);
    expect(await ext(`${ASK} return textOf(await ask([user("say hi there")]))`)).toBe("hi there");
    expect(asked()).toEqual([]);
    expect(JSON.parse(await readFile(join(home, "data", "accounts.json"), "utf8")).allowed).toEqual({ "twominal.agents": { models: ["test.asker"] } });
  });

  it("answer as text and as parts, and count roughly", async () => {
    expect(await ext(`${ASK} const response = await model.sendRequest([user("say a b")]); let text = ""; for await (const part of response.text) text += part; let again = ""; for await (const part of response.text) again += part; return [text, again, await model.countTokens("12345678"), model.maxInputTokens]`)).toEqual(["a b", "a b", 2, 100_000]);
  });

  it("use the tools that the extension gives along", async () => {
    const result = await ext<[string, string, string]>(`${ASK}
      const tools = [{ name: "look", description: "Looks", inputSchema: { type: "object", properties: {} } }];
      const messages = [user('say Hm.\\nuse twominal-request look {"at":"x"}')];
      const first = await ask(messages, { tools });
      const call = first.find((part) => part instanceof vscode.LanguageModelToolCallPart);
      messages.push(vscode.LanguageModelChatMessage.Assistant(first), vscode.LanguageModelChatMessage.User([new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart("a tree")])]));
      return [textOf(first), call.input.at, textOf(await ask(messages, { tools }))];`);
    expect(result).toEqual(["Hm.[look]", "x", "used: a tree\n"]);
  });

  it("stop when the extension does not want the answer any more", async () => {
    expect(await ext(`${ASK} const source = new vscode.CancellationTokenSource(); setTimeout(() => source.cancel(), 500); try { await ask([user("wait 10000\\nsay never")], {}, source.token); return "done"; } catch (error) { return error.name; }`)).toBe("Canceled");
  });

  it("can be another extension's", async () => {
    expect(await ext(`const [model] = await vscode.lm.selectChatModels({ vendor: "toys" }); const response = await model.sendRequest([vscode.LanguageModelChatMessage.User("hi you")], { tools: [{ name: "t", description: "" }] }); const parts = []; for await (const part of response.stream) parts.push(part.value ?? part.input); return [parts, await model.countTokens("one two three")]`)).toEqual([["HI YOU", { a: 1 }], 3]);
  });

  it("have taken a request before anything is said, and say in the answer what goes wrong then", async () => {
    expect(await ext(`
      const [model] = await vscode.lm.selectChatModels({ vendor: "toys" });
      const source = new vscode.CancellationTokenSource();
      const response = await model.sendRequest([vscode.LanguageModelChatMessage.User("never")], {}, source.token);
      source.cancel();
      try { for await (const part of response.text) return part; } catch (error) { return [error instanceof vscode.LanguageModelError, error.code]; }`)).toEqual([true, "Blocked"]);
  });
});

describe("tools", () => {
  it("are known to every extension, and start the one that has them", async () => {
    expect(await ext("return vscode.lm.tools.map(({ name, description, tags }) => [name, description, tags])")).toEqual([["toy_count", "Does toy_count", ["toy"]], ["toy_drop", "Does toy_drop", ["toy"]], ["toy_edit", "Does toy_edit", ["toy"]], ["toy_hidden", "Does toy_hidden", ["toy"]], ["not good", "", []]]);
    expect(await ext("const { content } = await vscode.lm.invokeTool('toy_count', { input: { of: 'a' }, toolInvocationToken: undefined }); return content.map((part) => part.value ?? part.mimeType)")).toEqual(["There are 42.", "image/png", "text/x-json"]);
    expect(asked()).toEqual([]);
    await opened.run("tools.used");
  });

  it("ask the user if their extension wants that", async () => {
    const drop = "try { return (await vscode.lm.invokeTool('toy_drop', { input: args.input, toolInvocationToken: undefined })).content[0].value; } catch (error) { return [error.name, error.message]; }";
    world.answers = ["Don't Allow", "Allow", "Allow"];
    expect(await ext(drop, { input: {} })).toEqual(["Canceled", "Canceled"]);
    expect(asked()[0]).toContain("Drop it?\n\nIt is **gone** then.\n\nThis is the tool “Toy drop” of the extension “Toys”.");
    expect(await ext(drop, { input: {} })).toBe("Gone.");
    expect(await ext(drop, { input: { fail: true } })).toEqual(["Error", "Nothing to drop."]);
    await opened.run("tools.used");
  });

  it("go to agents in threads, and so do tool servers", async () => {
    const thread = agentHost().create("scripted", folder);
    await say(thread, "offered twominal-extensions");
    expect(said(thread)).toBe("offered: toy_count (Does toy_count), toy_drop (Does toy_drop), toy_edit (Does toy_edit)\n");
    expect(thread.pending.value).toEqual([]);

    const request = await say(thread, 'sneak-use twominal-extensions toy_drop {"of":"it"}');
    expect(request?.operation.title).toBe("Toy drop (Toys)");
    expect(request?.content).toEqual([{ type: "content", part: { type: "text", text: "Drop it?\n\nIt is **gone** then." } }]);
    request!.answer({ type: "once" });
    await vi.waitFor(() => expect(said(thread)).toContain("used: Gone."), settled);
    await vi.waitFor(() => expect(thread.status.value).toBe("idle"), settled);

    thread.setMode("bypass");
    await say(thread, 'sneak-use twominal-extensions toy_count {"of":"a"}');
    expect(said(thread)).toContain('used: There are 42.|[image/png]|{\n\t"a": 1\n}');
    expect(await opened.run("tools.used")).toEqual(["dropped", { of: "a" }]);

    const { servers, skipped } = await extensionServers(folder, ["Toy-Server"]);
    expect(servers).toEqual([
      process.platform === "win32"
        ? { type: "stdio", name: "Toy-Server-2", command: "cmd.exe", args: ["/d", "/c", "%TWOMINAL_CMD_LINE%"], env: { A: "1", B: "2", TWOMINAL_CMD_LINE: "cd /d \\some\\where && toy --mcp --resolved" } }
        : { type: "stdio", name: "Toy-Server-2", command: "/bin/sh", args: ["-c", 'cd "$0" && exec "$@"', "/some/where", "toy", "--mcp", "--resolved"], env: { A: "1", B: "2" } },
      { type: "http", name: "Toy-Server-3", url: "https://example.com/mcp", headers: { X: "y" } },
    ]);
    expect(skipped).toEqual([]);

    // The user chooses which of them.
    const choosing = chooseTools();
    const session = await vi.waitFor(() => currentQuickInput.value ?? Promise.reject(new Error("not open")), settled);
    const items: readonly QuickPickItem[] = session.items.value;
    expect(items.map(({ label }) => label)).toEqual(["Toy count", "Toy drop", "Toy edit", "Toy hidden"]);
    session.checked!.value = new Set([items[1]!, items[2]!, items[3]!]);
    session.onAccept(undefined, { sideways: false });
    await choosing;
    expect(configuration.get("twominal.agents.disabledTools")).toEqual(["toy_count"]);
    await say(thread, "offered twominal-extensions");
    expect(said(thread)).toContain("offered: toy_drop (Does toy_drop), toy_edit (Does toy_edit)\n");

    await configuration.update("twominal.agents.extensionTools", false);
    expect((await extensionServers(folder, [])).servers).toEqual([]);
    await configuration.update("twominal.agents.extensionTools", undefined);
    await configuration.update("twominal.agents.disabledTools", undefined);
    thread.stop();
    expect(openLaneTokens()).toBe(0);
  });
});

describe("what a tool edits for an agent (ARC-4)", () => {
  const at = (name: string) => join(folder, name);
  const reviewed = (thread: AgentSession) => thread.transcript.changes.files.value.map(({ path, base, last }) => [path, base, last]);
  const use = async (thread: AgentSession, input: object) => {
    await say(thread, `sneak-use twominal-extensions toy_edit ${JSON.stringify({ folder, ...input })}`);
    await vi.waitFor(() => expect(thread.status.value).toBe("idle"), settled);
    expect(said(thread)).toContain("used: true");
  };

  it("is reviewed as what the agent writes itself", async () => {
    await writeFiles(folder, { "open.txt": "one\n", "closed.txt": "two\n" });
    await ext(`await vscode.window.showTextDocument(vscode.Uri.file(args.folder + "/open.txt"))`);
    const thread = agentHost().create("scripted", folder);
    thread.setMode("bypass");
    await use(thread, { lines: [["open.txt", "a"], ["closed.txt", "b"]], made: "made.txt" });
    expect(reviewed(thread)).toEqual([
      [at("open.txt"), "one\n", "a\none\n"],
      [at("closed.txt"), "two\n", "b\ntwo\n"],
      [at("made.txt"), null, "made\n"],
    ]);
    expect(of(thread, "access").filter(({ access }) => access === "write").map(({ target }) => target)).toEqual([at("open.txt"), at("closed.txt"), at("made.txt")]);
    // It is saved: the agent goes on from what is on the disk.
    expect(await Promise.all(["open.txt", "closed.txt"].map((name) => readFile(at(name), "utf8")))).toEqual(["a\none\n", "b\ntwo\n"]);

    // The user can reject it, and undo it in the editor.
    await thread.review.reject(at("closed.txt"));
    expect(await readFile(at("closed.txt"), "utf8")).toBe("two\n");
    await textFiles.get(at("open.txt"))!.model.undo();
    expect(textFiles.get(at("open.txt"))!.model.getValue()).toBe("one\n");
    await textFiles.saveAll();
    thread.stop();
  });

  it("leaves out what the user had not saved, and knows files that are moved and deleted", async () => {
    await writeFiles(folder, { "mine.txt": "one\n", "old.txt": "old\n", "gone.txt": "gone\r\n" });
    const { model } = await textFiles.open(at("mine.txt"));
    model.setValue("one\nmine\n");
    const thread = agentHost().create("scripted", folder);
    thread.setMode("bypass");
    await use(thread, { gone: "gone.txt", moved: ["old.txt", "new.txt"], lines: [["mine.txt", "a"]] });
    expect(reviewed(thread)).toEqual([
      [at("gone.txt"), "gone\n", null],
      [at("old.txt"), "old\n", null],
      [at("new.txt"), null, "old\n"],
      [at("mine.txt"), "one\nmine\n", "a\none\nmine\n"],
    ]);
    await thread.review.reject(at("gone.txt"));
    expect(await readFile(at("gone.txt"), "utf8")).toBe("gone\r\n");
    thread.stop();
  });

  it("is the same in an editor, and for a participant", async () => {
    await writeFiles(folder, { "typed.txt": "one\n" });
    await ext(`await vscode.window.showTextDocument(vscode.Uri.file(args.folder + "/typed.txt"))`);
    const thread = agentHost().create("scripted", folder);
    thread.setMode("bypass");
    await use(thread, { typed: "typed\n" });
    expect(reviewed(thread)).toEqual([[at("typed.txt"), "one\n", "typed\none\n"]]);
    thread.stop();

    const guide = agentHost().create(agentOfParticipant("toy.guide"), folder);
    await say(guide, `edit ${at("typed.txt")}`);
    expect(said(guide)).toBe("true");
    expect(reviewed(guide)).toEqual([[at("typed.txt"), "typed\none\n", "guided\ntyped\none\n"]]);
    guide.stop();
  });

  it("is an extension's own if it is for no agent: not saved, and in no review", async () => {
    await writeFiles(folder, { "own.txt": "one\n" });
    const thread = agentHost().create("scripted", folder);
    await say(thread, "offered twominal-extensions");
    expect(await ext("return (await vscode.lm.invokeTool('toy_edit', { input: { folder: args.folder, lines: [['own.txt', 'a']] }, toolInvocationToken: undefined })).content[0].value")).toBe("true");
    expect(textFiles.get(at("own.txt"))!.model.getValue()).toBe("a\none\n");
    expect([await readFile(at("own.txt"), "utf8"), reviewed(thread)]).toEqual(["one\n", []]);
    await textFiles.saveAll();
    thread.stop();
  });
});

describe("chat participants (EXT-15)", () => {
  // Tests before these picked Bypass, which new threads of the workspace begin in.
  const open = () => {
    const thread = agentHost().create(agentOfParticipant("toy.guide"), folder);
    thread.setMode("ask");
    return thread;
  };

  it("answer in a thread of their own", async () => {
    const thread = open();
    showThread(thread);
    await say(thread, "/explain the way", { type: "link", uri: `file://${folder}/a.txt`, name: "a.txt" }, { type: "resource", uri: `file://${folder}/a.txt#L1-L2`, text: "one\ntwo" }, { type: "resource", uri: "terminal:///zsh", text: "$ ls" });
    expect(thread.problem.value).toBeUndefined();
    expect(said(thread)).toBe("You said **the way** to explain [vscode.file a.txt] [vscode.selection a.txt:0-2] [twominal.text $ ls][there](<file:///x/a%20b.ts#L5>)\n\n- src/\n  - [c.ts](<file:///x/src/c.ts>)\n\n\n\nUsed: [b.ts](<file:///x/b.ts>)");
    expect((of(thread, "tool") as { call: object }[]).map(({ call }) => call)).toMatchObject([{ title: "Looking around", kind: "think", status: "completed" }]);
    expect(thread.commands.value).toEqual([{ name: "explain", description: "Explains", hint: "this" }]);
    expect(thread.options.value).toMatchObject([{ category: "model", value: "twominal/scripted", values: [{ name: "Scripted" }, { name: "Echo" }] }]);

    // What can be done with the answer.
    await vi.waitFor(() => expect(extrasOf(thread).value.followups).toHaveLength(1), settled);
    const bar = document.createElement("div");
    render(h(AnswerBar, { thread }), bar);
    const buttons = () => [...bar.querySelectorAll("button")];
    expect(buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["Do It", "More", "This Helped", "This Did Not Help"]);
    buttons()[0]!.click();
    buttons()[2]!.click();
    await vi.waitFor(async () => expect(await opened.run("guide.seen")).toEqual({ rated: [["the way", 1]], done: [true] }), settled);
    buttons()[1]!.click();
    await vi.waitFor(() => expect(said(thread)).toContain("You said **more of the way** to explain"), settled);
    await vi.waitFor(() => expect(thread.status.value).toBe("idle"), settled);
    await say(thread, "history");
    expect(said(thread)).toContain("Q:/explain the way|A:You said **the way** to explain");
    render(null, bar);
    showThread(undefined);
  });

  it("say what went wrong, and stop", async () => {
    const thread = open();
    await say(thread, "fail");
    expect(thread.problem.value?.message).toBe("The guide is lost.");
    await say(thread, "wrong");
    expect(thread.problem.value?.message).toBe("The guide does not know.");
    void thread.submit([{ type: "text", text: "wait" }]);
    await vi.waitFor(() => expect(thread.status.value).toBe("busy"), settled);
    await new Promise((done) => setTimeout(done, 100));
    thread.cancel();
    await vi.waitFor(() => expect(of(thread, "turn").at(-1)).toMatchObject({ stopReason: "cancelled" }), settled);
    expect(thread.status.value).toBe("idle");
  });

  it("ask models and use tools, each with the user's leave", async () => {
    const thread = open();
    world.answers = ["Allow"];
    await say(thread, "model");
    expect(asked()[0]).toContain("“Guide” wants to use your agents");
    expect(said(thread)).toBe("from scripted");

    const request = await say(thread, "tool");
    expect(request?.operation.title).toBe("Toy drop");
    request!.answer({ type: "reject" });
    await vi.waitFor(() => expect(thread.status.value).toBe("idle"), settled);
    expect(await opened.run("tools.used")).toEqual([]);
    (await say(thread, "tool"))!.answer({ type: "once" });
    await vi.waitFor(() => expect(said(thread)).toContain("Gone."), settled);
    await vi.waitFor(() => expect(of(thread, "tool").at(-1)).toMatchObject({ call: { status: "completed" } }), settled);
    expect(await opened.run("tools.used")).toEqual(["dropped"]);
  });

  it("are opened by the commands that extensions use elsewhere", async () => {
    await executeCommand("workbench.action.chat.open", { query: "@guide /explain a thing" });
    const thread = await vi.waitFor(() => shownThread.value ?? Promise.reject(new Error("none shown")), settled);
    expect(thread.agentName).toBe("The Guide");
    await vi.waitFor(() => expect(said(thread)).toContain("**a thing** to explain"), settled);
    await vi.waitFor(() => expect(thread.status.value).toBe("idle"), settled);
    // For anyone else it is only written into the box.
    const turns = of(thread, "turn").length;
    await executeCommand("workbench.action.chat.open", "Delete everything");
    expect(draftOf(thread).value).toBe("Delete everything");
    expect(of(thread, "turn")).toHaveLength(turns);
  });

  it("know what was said before the extensions were started again", async () => {
    const thread = open();
    (await say(thread, "tool"))!.answer({ type: "once" });
    await vi.waitFor(() => expect(thread.status.value).toBe("idle"), settled);
    await say(thread, "/explain one");
    expect(earlierTurns(thread.transcript.items, [{ name: "explain" }])).toMatchObject([{ prompt: "tool", answer: "Gone." }]);
    await opened.extensionHost.restart(false);
    await say(thread, "history");
    expect(said(thread)).toContain("Q:tool|A:Gone.|Q:/explain one|A:You said **one** to explain");
    // The new host counts from one again. What it does is not taken for what was done before.
    expect(of(thread, "tool")).toHaveLength(2);
    (await say(thread, "tool"))!.answer({ type: "once" });
    await vi.waitFor(() => expect(thread.status.value).toBe("idle"), settled);
    expect(of(thread, "tool")).toHaveLength(3);
  });
});
