// @vitest-environment happy-dom
// What travels between extensions and agents, put into the words of the other
// side (SRS EXT-15). `extensions/host/ai.node.test.ts` has the rest.

import { expect, it } from "vitest";
import { monaco } from "../../editor-core/monaco";
import { USER } from "../../extension-host/protocol/ai";
import { readQuery } from "./chatCommands";
import { serverFor, serverName } from "./extensionAi";
import { answerOf, base64Of, questionOf, signalOf, tokenOf } from "./modelParts";
import { linkTo, questionIn, splitCommand, treeText } from "./participants";

it("gives each tool server a name that no other has", () => {
  expect(serverName("My Server (beta)", new Set())).toBe("My-Server-beta");
  expect(serverName("a b", new Set(["a-b", "a-b-2"]))).toBe("a-b-3");
  expect(serverName("服务器", new Set())).toBe("server");
});

it("starts a tool server in its folder", () => {
  const data = { type: "stdio" as const, label: "One", command: "run me", args: ["x"], env: {}, cwd: "/a b" };
  expect(serverFor(data, "one", "/work", false)).toEqual({ type: "stdio", name: "one", command: "/bin/sh", args: ["-c", 'cd "$0" && exec "$@"', "/a b", "run me", "x"], env: {} });
  expect(serverFor({ ...data, cwd: "/work" }, "one", "/work", false)).toMatchObject({ command: "run me", args: ["x"] });
  const server = serverFor({ ...data, cwd: "d:\\a b", args: ["it's"], env: { A: "1" } }, "one", "c:\\work", true);
  expect(server).toEqual({ type: "stdio", name: "one", command: "cmd.exe", args: ["/d", "/c", "%TWOMINAL_CMD_LINE%"], env: { A: "1", TWOMINAL_CMD_LINE: 'cd /d "d:\\a b" && "run me" "it\'s"' } });
});

it("turns what an extension says to a model into what an agent takes", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const question = questionOf({
    extension: "some.extension",
    messages: [
      { role: USER, name: "Ann", content: [{ type: "text", value: "Look" }, { type: "data", mime: "image/png", data: new Uint8Array([1, 2, 3]) }, { type: "data", mime: "application/json", data: bytes("{}") }, { type: "data", mime: "application/pdf", data: bytes("1234") }] },
      { role: USER + 1, content: [{ type: "call", id: "1", name: "look", input: {} }] },
    ],
    tools: [{ name: "look", description: "Looks" }],
    mustUseTool: true,
  });
  expect(question).toEqual({
    messages: [
      { from: "user", name: "Ann", parts: [{ type: "text", text: "Look" }, { type: "image", mimeType: "image/png", data: "AQID" }, { type: "text", text: "{}" }, { type: "text", text: "[4 bytes of application/pdf]" }] },
      { from: "model", parts: [{ type: "call", id: "1", name: "look", input: {} }] },
    ],
    tools: [{ name: "look", description: "Looks" }],
    mustUseTool: true,
  });
  expect(answerOf([{ type: "result", id: "1", content: [{ type: "text", value: "a" }] }, { type: "text", value: "b" }])).toEqual([{ type: "text", text: "a" }, { type: "text", text: "b" }]);
  expect(atob(base64Of(new Uint8Array(100_000)))).toHaveLength(100_000);
});

it("passes on that something is not wanted any more", () => {
  const controller = new AbortController();
  const signal = signalOf(tokenOf(controller.signal));
  expect(signal.aborted).toBe(false);
  controller.abort();
  expect(signal.aborted).toBe(true);
  expect(signalOf(tokenOf(controller.signal)).aborted).toBe(true);
  expect(signalOf(undefined).aborted).toBe(false);
});

it("takes only the slash commands of the participant as such", () => {
  const commands = [{ name: "fix" }];
  expect(splitCommand("/fix this\nline", commands)).toEqual({ command: "fix", prompt: "this\nline" });
  expect(splitCommand(" /fix", commands)).toEqual({ command: "fix", prompt: "" });
  expect(splitCommand("/usr/bin is a folder", commands)).toEqual({ prompt: "/usr/bin is a folder" });
  expect(splitCommand("do /fix", commands)).toEqual({ prompt: "do /fix" });
});

it("gives a participant the files that the user added", () => {
  const { prompt, references } = questionIn([{ type: "text", text: "Why?" }, { type: "link", uri: "file:///a/b%20c.ts", name: "b c.ts" }, { type: "resource", uri: "file:///a/d.ts#L3", text: "x" }], []);
  expect(prompt).toBe("Why?");
  expect(references.map(({ id, description }) => [id, description])).toEqual([["vscode.file", "b c.ts"], ["vscode.selection", "Lines 3 to 3 of d.ts"]]);
  expect(references[1]!.value).toMatchObject({ range: [2, 0, 3, 0] });
});

it("gives a participant the text of a passage in a PDF, which it cannot read itself (WB-17)", () => {
  const { references } = questionIn([{ type: "resource", uri: "file:///a/the%20spec.pdf#page=3-4", text: "a passage" }], []);
  expect(references).toEqual([{ id: "twominal.text", value: "a passage", description: "the spec.pdf, pp. 3–4" }]);
});

it("writes places and files as links that stay in one piece", () => {
  const uri = monaco.Uri.file("/a/b [c](d).ts");
  expect(linkTo(uri, [4, 0, 5, 0])).toBe(`[b \\[c\\](d).ts:5](<${uri.toString()}#L5>)`);
  expect(linkTo(uri, undefined, "*the* file")).toBe(`[\\*the\\* file](<${uri.toString()}>)`);
  expect(treeText(monaco.Uri.file("/x"), [{ name: "src", children: [{ name: "a.ts" }] }, { name: "b.ts" }])).toBe("- src/\n  - [a.ts](<file:///x/src/a.ts>)\n- [b.ts](<file:///x/b.ts>)\n");
});

it("reads what other extensions give the command that opens a chat", () => {
  expect(readQuery("hi")).toEqual({ text: "hi", partial: false });
  expect(readQuery({ query: "hi", isPartialQuery: true })).toEqual({ text: "hi", partial: true });
  expect(readQuery({ query: 1 })).toEqual({ text: "", partial: false });
  expect(readQuery(undefined)).toEqual({ text: "", partial: false });
});
