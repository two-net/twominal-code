import { describe, expect, it, vi } from "vitest";
import { collectServers, describeServer, parseServers, type ToolServerHost } from "./toolServers";
import { countChanges, diffLines, fileOfLink, revealHidden, splitCommandLine, STATUS } from "./agentText";

describe("tool servers (ACP-15)", () => {
  const user = `{ // mine
    "servers": { "db": { "command": "db-server", "args": ["--port", 1], "env": { "KEY": "\${input:key}" } }, "web": { "url": "https://example.com/mcp", "headers": { "Authorization": "x" } } },
    "inputs": [{ "id": "key", "type": "promptString", "password": true }],
  }`;
  const workspace = `{ "servers": { "db": { "type": "stdio", "command": "./run me", "cwd": "/x" }, "old": { "type": "sse", "url": "https://example.com/sse" }, "bad": { "args": [] } } }`;

  function host(files: Record<string, string>, approve = vi.fn(async () => true)) {
    const kept = new Map<string, { fingerprint: string; allowed: boolean }>();
    const value: ToolServerHost = {
      userFile: "/user/mcp.json",
      read: async (path) => files[path],
      resolve: async (server) => server,
      approve,
      decisions: { get: (file) => kept.get(file), set: (file, decision) => void kept.set(file, decision) },
    };
    return { value, approve, files };
  }
  const collect = (from: ToolServerHost) => collectServers("/work", "/work/.vscode/mcp.json", from);

  it("reads VS Code's file", () => {
    const { servers, inputs } = parseServers(user);
    expect(servers.map((s) => s.server)).toEqual([
      { type: "stdio", name: "db", command: "db-server", args: ["--port", "1"], env: { KEY: "${input:key}" } },
      { type: "http", name: "web", url: "https://example.com/mcp", headers: { Authorization: "x" } },
    ]);
    expect(inputs).toMatchObject([{ id: "key" }]);
    expect(servers.map(describeServer)).toEqual(["KEY=${input:key} db-server --port 1", "https://example.com/mcp (sends Authorization)"]);
    expect(parseServers("nonsense").servers).toEqual([]);
  });

  it("asks before it passes on a workspace's servers, once for the same ones", async () => {
    const { value, approve, files } = host({ "/user/mcp.json": user, "/work/.vscode/mcp.json": workspace });
    const { servers, skipped } = await collect(value);
    expect(servers.map((s) => (s.type === "stdio" ? s.command : s.url))).toEqual(["./run me", "https://example.com/mcp", "https://example.com/sse"]);
    expect(skipped).toEqual([expect.stringContaining("“bad”"), expect.stringContaining('"cwd"')]);
    await collect(value);
    expect(approve).toHaveBeenCalledTimes(1);
    files["/work/.vscode/mcp.json"] = workspace.replace("./run me", "./run other");
    await collect(value);
    expect(approve).toHaveBeenCalledTimes(2);
  });

  it("leaves out what the user refused, and does not ask for the user's own", async () => {
    const refuse = vi.fn(async () => false);
    const { value } = host({ "/user/mcp.json": user, "/work/.vscode/mcp.json": workspace }, refuse);
    const { servers, skipped } = await collect(value);
    expect(servers.map((s) => s.name)).toEqual(["db", "web"]);
    expect(skipped.at(-1)).toContain("did not allow");
    await collect(value);
    expect(refuse).toHaveBeenCalledTimes(1);
  });

  it("goes on without a server whose input was cancelled or whose variable is wrong", async () => {
    const { value } = host({ "/user/mcp.json": user });
    value.resolve = async (server) => {
      if (server.name === "web") throw new Error("no such variable");
      return undefined;
    };
    expect(await collect(value)).toEqual({ servers: [], skipped: [expect.stringContaining("not given"), expect.stringContaining("no such variable")] });
  });
});

describe("the states of an agent", () => {
  it("each have a sign and a name of their own, not only a colour (ANI-3)", () => {
    const all = Object.values(STATUS);
    expect(new Set(all.map(({ icon }) => icon)).size).toBe(all.length);
    expect(new Set(all.map(({ label }) => label)).size).toBe(all.length);
  });
});

describe("a diff", () => {
  const show = (before: string | null, after: string) => diffLines(before, after).map(({ type, text }) => `${{ same: " ", added: "+", removed: "-", gap: "@" }[type]}${text}`);

  it("shows what changes with the lines around it", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const after = [...before];
    after[9] = "changed";
    after.splice(12, 0, "new");
    expect(show(`${before.join("\n")}\n`, `${after.join("\n")}\n`)).toEqual(["@", " line 7", " line 8", " line 9", "-line 10", "+changed", " line 11", " line 12", "+new", " line 13", " line 14", " line 15", "@"]);
    expect(countChanges(diffLines(before.join("\n"), after.join("\n")))).toEqual({ added: 2, removed: 1 });
  });

  it("shows new, emptied and unchanged files for what they are", () => {
    expect(show(null, "a\nb\n")).toEqual(["+a", "+b"]);
    expect(show("a\n", "")).toEqual(["-a"]);
    expect(show("a\nb", "a\nb")).toEqual([]);
    expect(show("a\r\nb", "a\nb")).toEqual(["@Only line endings change."]);
    expect(show(null, "")).toEqual([]);
  });
});

describe("text that hides something", () => {
  it("is shown with what it hides", () => {
    expect(revealHidden("rm a\u202etxt.exe\u200b")).toEqual(["rm a", { code: "U+202E" }, "txt.exe", { code: "U+200B" }]);
    expect(revealHidden("plain\ttext\nüñ 漢字 👍")).toEqual(["plain\ttext\nüñ 漢字 👍"]);
    expect(revealHidden("")).toEqual([""]);
    expect(revealHidden("a\u{e0041}b")).toEqual(["a", { code: "U+E0041" }, "b"]);
  });
});

describe("a command line", () => {
  it.each([
    ["node agent.js --acp", ["node", "agent.js", "--acp"]],
    [`"/my apps/agent" 'a b' c\\ d "say \\"hi\\""`, ["/my apps/agent", "a b", "c d", 'say "hi"']],
    ["C:\\tools\\agent.exe -x ''", ["C:\\tools\\agent.exe", "-x", ""]],
    ["  ", []],
  ])("%s", (line, words) => expect(splitCommandLine(line)).toEqual(words));
});

describe("a link to a file", () => {
  it.each([
    ["src/a.ts", { path: "src/a.ts" }],
    ["src/a.ts:12", { path: "src/a.ts", line: 12 }],
    ["/x/my%20file.ts:12:3", { path: "/x/my file.ts", line: 12 }],
    ["file:///x/a.ts#L7-L9", { path: "/x/a.ts", line: 7 }],
    ["file:///x/a%20b.pdf#page=3", { path: "/x/a b.pdf", page: 3 }],
    ["file:///x/a.pdf#page=3-4", { path: "/x/a.pdf", page: 3 }],
    ["file:///x/a%20b.mp4#t=12.499", { path: "/x/a b.mp4", time: 12.499 }],
    ["a.webm#t=7,9.5", { path: "a.webm", time: 7 }],
    ["100%.txt", { path: "100%.txt" }],
    ["command:workbench.action.quit", undefined],
    ["javascript:alert(1)", undefined],
    ["#heading", undefined],
  ])("%s", (href, file) => expect(fileOfLink(href)).toEqual(file));
});
