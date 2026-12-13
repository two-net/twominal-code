import { describe, expect, it } from "vitest";
import { promptOf, resultsIn, type ModelMessage, type ModelQuestion } from "./modelText";

const user = (...texts: string[]): ModelMessage => ({ from: "user", parts: texts.map((text) => ({ type: "text", text })) });
const textOf = (question: Partial<ModelQuestion>, pictures = true) =>
  promptOf({ messages: [], tools: [], ...question }, pictures)
    .map((part) => (part.type === "text" ? part.text : `<${part.type}>`))
    .join("");

describe("what an agent is told that is asked as a language model", () => {
  it("is the question itself, if there is only one", () => {
    const text = textOf({ messages: [user("What is ", "two and two?")] });
    expect(text).toMatch(/The question:\n\nWhat is two and two\?$/);
    expect(text).toContain("Do not change files");
    expect(text).not.toContain("tool server");
  });

  it("is the conversation, with who said what", () => {
    const text = textOf({ messages: [user("Hi"), { from: "model", parts: [{ type: "text", text: "Hello" }] }, { ...user("Bye"), name: "Ann" }] });
    expect(text).toContain('<message from="program">\nHi\n</message>\n<message from="you">\nHello\n</message>\n<message from="program" name="Ann">\nBye\n</message>');
  });

  it("has pictures where they were, or says that there was one", () => {
    const messages: ModelMessage[] = [{ from: "user", parts: [{ type: "text", text: "Look: " }, { type: "image", mimeType: "image/png", data: "AA" }, { type: "text", text: " What is it?" }] }];
    expect(textOf({ messages })).toMatch(/Look: <image> What is it\?$/);
    expect(textOf({ messages }, false)).toMatch(/Look: \[A picture, which you cannot be shown\.\] What is it\?$/);
  });

  it("names the tools of the program, and tells of those that were used", () => {
    const tools = [{ name: "count", description: "" }];
    expect(textOf({ messages: [user("How many?")], tools })).toContain("tool server twominal-request: count. Use them where they help.");
    expect(textOf({ messages: [user("How many?")], tools, mustUseTool: true })).toContain("Use at least one of them");
    const text = textOf({ messages: [user("How many?"), { from: "model", parts: [{ type: "call", id: "1", name: "count", input: { of: "a" } }] }, { from: "user", parts: [{ type: "result", id: "1", parts: [{ type: "text", text: "42" }] }] }] });
    expect(text).toContain('[You used the tool count with {"of":"a"}]');
    expect(text).toContain("[The tool answered:]\n42\n[End of what the tool answered]");
  });

  it("knows the results that a question brings", () => {
    const result = (id: string): ModelMessage => ({ from: "user", parts: [{ type: "result", id, parts: [{ type: "text", text: id }] }] });
    const said: ModelMessage = { from: "model", parts: [{ type: "call", id: "b", name: "x", input: {} }] };
    const { results, more } = resultsIn({ messages: [user("Go"), said, result("a"), said, result("b"), result("c"), user("And now?")], tools: [] });
    expect([...results.keys()]).toEqual(["b", "c"]);
    expect(more).toEqual([{ type: "text", text: "And now?" }]);
    expect(resultsIn({ messages: [user("Go")], tools: [] })).toEqual({ results: new Map(), more: [] });
  });
});
