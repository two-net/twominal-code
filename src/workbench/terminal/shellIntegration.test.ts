import { describe, expect, it } from "vitest";
import { setOS } from "../../base/os";
import { changesFor, type Mutator } from "./environment";
import { MarkReader, ShellIntegration } from "./shellIntegration";

const mark = (text: string) => `\x1b]633;${text}\x07`;

describe("the marks in a terminal's output", () => {
  it("are taken out of it", () => {
    const reader = new MarkReader();
    expect(reader.read(`a${mark("A")}$ ${mark("B")}`)).toEqual(["a", { mark: "A", values: [] }, "$ ", { mark: "B", values: [] }]);
    expect(reader.read(`\x1b[1mb\x1b]0;title\x07${mark("E;echo \\x3b \\\\x3b\\x0a;n")}`)).toEqual(["\x1b[1mb\x1b]0;title\x07", { mark: "E", values: ["echo ; \\x3b\n", "n"] }]);
    expect(reader.read("\x1b]633;D;1\x1b\\after")).toEqual([{ mark: "D", values: ["1"] }, "after"]);
  });

  it("may come in pieces", () => {
    const whole = `one${mark("P;Cwd=/a b")}two\x1b[0m${mark("C")}three`;
    const joined = (pieces: ReturnType<MarkReader["read"]>) => pieces.reduce<(string | object)[]>((all, piece) => (typeof piece === "string" && typeof all.at(-1) === "string" ? [...all.slice(0, -1), all.at(-1) + piece] : [...all, piece]), []);
    const expected = new MarkReader().read(whole);
    for (let at = 1; at < whole.length; at++) {
      const reader = new MarkReader();
      expect(joined([...reader.read(whole.slice(0, at)), ...reader.read(whole.slice(at))])).toEqual(expected);
    }
  });

  it("do not keep the output back for long", () => {
    const reader = new MarkReader();
    expect(reader.read("\x1b]633;E;never ends")).toEqual([]);
    expect(reader.read("x".repeat(1 << 18)).join("")).toHaveLength((1 << 18) + "\x1b]633;E;never ends".length);
    expect(reader.read("next")).toEqual(["next"]);
  });
});

describe("a shell that says what it runs", () => {
  const shell = () => {
    const integration = new ShellIntegration("n1");
    const seen: unknown[] = [];
    integration.onDidStart(({ line, trusted, cwd, key }) => seen.push(["start", line, trusted, cwd, key]));
    integration.onDidWrite((text) => seen.push(text));
    integration.onDidEnd(({ execution, code }) => seen.push(["end", execution.line, code]));
    return { integration, seen: () => seen.splice(0) };
  };

  it("has commands with their output and end", () => {
    const { integration, seen } = shell();
    expect(integration.ready.value).toBe(false);
    integration.read(`${mark("P;Cwd=/work")}${mark("A")}$ ${mark("B")}`);
    expect([integration.ready.value, integration.cwd.value]).toEqual([true, "/work"]);
    integration.read(`ls\r\n${mark("E;ls;n1")}${mark("C")}a\r\n`);
    expect(integration.execution.value?.line).toBe("ls");
    integration.read(`b${mark("D;0")}${mark("A")}$ `);
    expect(seen()).toEqual([["start", "ls", true, "/work", undefined], "a\r\n", "b", ["end", "ls", 0]]);
    expect(integration.execution.value).toBeUndefined();
  });

  it("knows those that were typed for somebody, and those that only look right", () => {
    const { integration, seen } = shell();
    integration.expect("k1");
    integration.read(`${mark("E;make;n1")}${mark("C")}${mark("D;2")}${mark("E;rm;guess")}${mark("C")}${mark("A")}`);
    expect(seen()).toEqual([["start", "make", true, undefined, "k1"], ["end", "make", 2], ["start", "rm", false, undefined, undefined], ["end", "rm", undefined]]);
  });
});

describe("what extensions change in the environment", () => {
  const mutator = (name: string, kind: Mutator["kind"], value: string, more: Partial<Mutator> = {}): Mutator => ({ name, kind, value, atStart: true, inShell: false, ...more });

  it("is for the program, for our script, or for both", () => {
    setOS("macos");
    const all = [{ mutators: [mutator("A", "replace", "1"), mutator("PATH", "prepend", "/x:"), mutator("B", "append", "a\\b\nc", { atStart: false, inShell: true }), mutator("PATH", "prepend", "/y:", { inShell: true })] }];
    expect(changesFor("/work", all)).toEqual({
      changes: [
        { name: "A", kind: "replace", value: "1" },
        { name: "PATH", kind: "prepend", value: "/x:" },
        { name: "PATH", kind: "prepend", value: "/y:" },
      ],
      script: "~ PATH /x:\n+ B a\\\\b\\nc\n^ PATH /y:",
    });
    setOS("linux");
    expect(changesFor("/work", [{ mutators: [mutator("PATH", "prepend", "/x:"), mutator("not a name", "replace", "1", { inShell: true })] }]).script).toBe("");
  });

  it("can be for one folder", () => {
    const all = [{ mutators: [mutator("A", "replace", "1", { folder: "/work/a" }), mutator("B", "replace", "2", { folder: "/work/b" })] }];
    const names = (cwd?: string) => changesFor(cwd, all).changes.map(({ name }) => name);
    expect([names("/work/a/deep"), names("/work/b"), names("/work/ab"), names()]).toEqual([["A"], ["B"], [], []]);
  });
});
