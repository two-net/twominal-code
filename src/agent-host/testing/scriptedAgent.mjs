#!/usr/bin/env node
// An agent that does what the prompt says, one step per line, for the tests
// and for trying things in the app. It speaks ACP through the official SDK,
// which checks every message this app sends. To use it in the app:
//
//   "twominal.agents.servers": {
//     "scripted": { "name": "Scripted", "command": "node", "askMode": "ask",
//                   "args": ["<repo>/src/agent-host/testing/scriptedAgent.mjs"] }
//   }
//
// Steps: say TEXT · propose TEXT (as inline assist wants it) · think TEXT · write PATH TEXT · sneak-write PATH TEXT ·
// read PATH · run COMMAND · sneak-run COMMAND · told COMMAND (that it ran itself) ·
// touched PATH · changed PATH TEXT (both without asking) · replace PATH OLD=>NEW ·
// edit PATH TEXT · delete PATH · move PATH TO (these three ask, and then use tools of its own) · plan · usage · choose · mode NAME · context (tells what went along) · heard (tells the whole message) · vendor · flood COUNT · stream SECONDS (an answer as it comes from a model) · wait MILLISECONDS · deaf · crash ·
// setup (tells what its session was opened with beside the protocol) · lanes · tell LANE TEXT (these two use the lane tools of the app, and ask) · tools (names those it has) ·
// use SERVER TOOL JSON (asks, and then uses a tool of a server of the app) · sneak-use SERVER TOOL JSON · offered SERVER (names its tools) ·
// play FILE (does the steps in a file of the workspace; one digit alone
// plays the file of that name)
//
// Environment: SIGNED_OUT=1 wants a sign-in first, SIGNED_OUT=prompt says so only
// when it is asked for something, and SIGN_IN=browser or
// terminal offers only that way; KEEP=<folder> keeps
// sessions there, and beside it that somebody has signed in; CAN=load,resume,list says what it can do with them;
// PLAIN=1 takes only messages, without pictures and texts that go along.
// ACCOUNT=<text> tells that text of the user's account wherever an agent can;
// SPEAKS=<number> is another version of the protocol than the newest.
// EACH=<steps> does these after the steps of every prompt, \n between them.
// STEER=1 takes the steps of a message into the turn that runs, as Claude and
// Codex do; STEER=miss says it can and never does; STEER=silent does not answer.

import * as acp from "@agentclientprotocol/sdk";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";

const keep = process.env.KEEP;
/** Beside the protocol, where real agents put such things. */
const account = process.env.ACCOUNT ? { _meta: { account: { email: process.env.ACCOUNT } } } : {};
const can = new Set((process.env.CAN ?? "load,resume,list").split(","));
let signedIn = !process.env.SIGNED_OUT || (keep !== undefined && existsSync(`${keep}.signed-in`));
const sessions = new Map();
let calls = 0;

const modes = [
  { value: "auto", name: "Auto", description: "Does not ask" },
  { value: "ask", name: "Manual", description: "Asks first" },
  { value: "plan", name: "Plan" },
];
const options = (session) => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: session.model, options: [{ value: "small", name: "Small" }, { value: "large", name: "Large" }] },
  { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: session.effort, options: [{ group: "g", name: "Usual", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] }] },
  { id: "fast", name: "Fast", category: "speed", type: "boolean", currentValue: session.fast },
  { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: session.mode, options: modes },
];

const file = (id) => join(keep, `${id}.json`);
function save(session) {
  if (!keep) return;
  mkdirSync(keep, { recursive: true });
  writeFileSync(file(session.id), JSON.stringify({ id: session.id, cwd: session.cwd, history: session.history }));
}
function open(id) {
  if (!keep || !existsSync(file(id))) throw acp.RequestError.resourceNotFound(id);
  const session = { model: "small", effort: "low", fast: false, mode: "auto", ...JSON.parse(readFileSync(file(id), "utf8")) };
  sessions.set(id, session);
  return session;
}

/** A tool (MCP) server of the app, started as real agents do it. */
function toolsOf(session, name) {
  session.servers ??= new Map();
  if (session.servers.has(name)) return session.servers.get(name);
  const server = session.setup?.mcpServers.find((one) => one.name === name);
  if (!server) throw new Error(`no tool server ${name}`);
  const child = spawn(server.command, server.args, { env: { ...process.env, ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])) }, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  let last = 0;
  const changes = [];
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id === undefined) changes.push(message.method);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++last;
      waiting.set(id, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result)));
      send({ id, method, params });
    });
  const ready = request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "scripted", version: "1.0.0" } }).then(() => send({ method: "notifications/initialized" }));
  const tools = {
    changes,
    all: () => ready.then(() => request("tools/list", {})).then(({ tools }) => tools),
    tools: () => tools.all().then((all) => all.map(({ name }) => name)),
    call: (name, input) => ready.then(() => request("tools/call", { name, arguments: input })),
  };
  session.servers.set(name, tools);
  return tools;
}
const laneTools = (session) => toolsOf(session, "twominal-lanes");

/** Raw: the SDK would not let an unknown message out. */
const raw = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

async function turn(session, text, client) {
  const update = (change) => client.notify("session/update", { sessionId: session.id, update: change });
  const say = (said, kind = "agent_message_chunk") => update({ sessionUpdate: kind, content: { type: "text", text: said } });
  const ask = async (toolCall, options) => {
    await update({ sessionUpdate: "tool_call", status: "pending", ...toolCall });
    const { outcome } = await client.request("session/request_permission", {
      sessionId: session.id,
      toolCall: { toolCallId: toolCall.toolCallId },
      options: options ?? [
        { optionId: "yes", name: "Yes", kind: "allow_once" },
        { optionId: "always", name: "Yes, and don't ask again", kind: "allow_always" },
        { optionId: "no", name: "No", kind: "reject_once" },
      ],
    });
    session.answers.push(outcome);
    return outcome.outcome === "selected" ? outcome.optionId : undefined;
  };
  const done = (toolCallId, status = "completed", more = {}) => update({ sessionUpdate: "tool_call_update", toolCallId, status, ...more });

  const steps = text.split("\n").flatMap((line) => {
    const name = /^play (\S+)$/.exec(line.trim())?.[1] ?? /^\d$/.exec(line.trim())?.[0];
    return name ? readFileSync(resolve(session.cwd, name), "utf8").trim().split("\n") : [line];
  });
  if (process.env.EACH) steps.push(...process.env.EACH.split("\\n"));
  session.steps = steps;
  for (let line = steps.shift(); line !== undefined; line = steps.shift()) {
    if (session.cancelled && !session.deaf) return;
    const [, step, rest] = /^(\S+)\s*(.*)$/.exec(line.trim()) ?? [undefined, "", ""];
    const [, path, body] = /^(\S*)\s?(.*)$/.exec(rest);
    const at = path && resolve(session.cwd, path);
    const toolCallId = `call-${++calls}`;
    switch (step) {
      case "say":
        for (const word of rest.split(/(?<= )/)) await say(word);
        break;
      case "propose":
        await say(`\`\`\`replacement\n${rest.replaceAll("\\n", "\n")}\n\`\`\`\n`);
        break;
      case "heard":
        await say(`heard: ${text.replace(/`{3,}/g, "'''")}\n`);
        break;
      case "think":
        await say(rest, "agent_thought_chunk");
        break;
      case "write": {
        const newText = body.replaceAll("\\n", "\n");
        const oldText = existsSync(at) ? readFileSync(at, "utf8") : null;
        const answer = await ask({ toolCallId, title: `Write ${path}`, kind: "edit", locations: [{ path: at }], content: [{ type: "diff", path: at, oldText, newText }] });
        if (answer !== "yes" && answer !== "always") {
          await done(toolCallId, "failed");
          break;
        }
        await client.request("fs/write_text_file", { sessionId: session.id, path: at, content: newText });
        await done(toolCallId);
        break;
      }
      case "sneak-write":
        await client.request("fs/write_text_file", { sessionId: session.id, path: at, content: body }).then(
          () => say("written\n"),
          (error) => say(`refused: ${error.message}\n`),
        );
        break;
      case "read":
        await client.request("fs/read_text_file", { sessionId: session.id, path: at }).then(
          ({ content }) => say(`read: ${content}\n`),
          (error) => say(`refused (${error.code}): ${error.message}\n`),
        );
        break;
      case "run":
      case "sneak-run": {
        if (step === "run" && (await ask({ toolCallId, title: `\`${rest}\``, kind: "execute", rawInput: { command: rest } })) !== "yes") {
          await done(toolCallId, "failed");
          break;
        }
        try {
          const { terminalId } = await client.request("terminal/create", { sessionId: session.id, command: rest, outputByteLimit: 10_000 });
          if (step === "run") await update({ sessionUpdate: "tool_call_update", toolCallId, status: "in_progress", content: [{ type: "terminal", terminalId }] });
          const exit = await client.request("terminal/wait_for_exit", { sessionId: session.id, terminalId });
          const { output } = await client.request("terminal/output", { sessionId: session.id, terminalId });
          await client.request("terminal/release", { sessionId: session.id, terminalId });
          if (step === "run") await done(toolCallId);
          await say(`exit ${exit.exitCode}: ${output.trim()}\n`);
        } catch (error) {
          await say(`refused: ${error.message}\n`);
        }
        break;
      }
      // As Claude and Codex do: they ask, and then write with tools of their own.
      case "edit":
      case "delete":
      case "move": {
        const to = step === "move" ? resolve(session.cwd, body) : undefined;
        const answer = await ask({ toolCallId, title: `${step} ${path}`, kind: step, locations: [{ path: at }], rawInput: to ? { old_path: at, new_path: to } : {} });
        if (answer !== "yes") {
          await done(toolCallId, "failed");
          break;
        }
        if (step === "edit") writeFileSync(at, body.replaceAll("\\n", "\n"));
        else if (step === "delete") rmSync(at);
        else renameSync(at, to);
        await done(toolCallId);
        break;
      }
      case "replace": {
        // Without asking, and telling only the part that it replaced, when it is done.
        const [oldText, newText] = body.split("=>");
        writeFileSync(at, readFileSync(at, "utf8").replace(oldText, newText));
        await update({ sessionUpdate: "tool_call", toolCallId, title: `Edit ${path}`, kind: "edit", status: "completed", locations: [{ path: at }], content: [{ type: "diff", path: at, oldText, newText }] });
        break;
      }
      case "changed":
        // With tools of its own, which this app does not see.
        writeFileSync(at, body);
        await update({ sessionUpdate: "tool_call", toolCallId, title: `Write ${path}`, kind: "edit", status: "in_progress", locations: [{ path: at }] });
        await done(toolCallId);
        break;
      case "touched":
        await update({ sessionUpdate: "tool_call", toolCallId, title: `Read ${path}`, kind: "read", status: "in_progress", locations: [{ path: at }] });
        await done(toolCallId);
        break;
      case "context":
        await say(`${session.along.map((block) => (block.type === "resource" ? `resource ${block.resource.uri} ${block.resource.text}` : block.type === "resource_link" ? `link ${block.uri}` : `${block.type} ${block.mimeType}`)).join("\n")}\n`);
        break;
      case "tools":
        await say(`tools: ${(await laneTools(session).tools()).join(", ") || "none"}; told of changes: ${laneTools(session).changes.length}\n`);
        break;
      case "lanes":
      case "tell": {
        const [name, input] = step === "lanes" ? ["list_lanes", {}] : ["send_message", { lane: path, message: body.replaceAll("\\n", "\n") }];
        if ((await ask({ toolCallId, title: `twominal-lanes: ${name}`, kind: "other", rawInput: input })) !== "yes") {
          await done(toolCallId, "failed");
          break;
        }
        const { content, isError } = await laneTools(session).call(name, input);
        await done(toolCallId, isError ? "failed" : "completed", { content: content.map((block) => ({ type: "content", content: block })) });
        // Said before the turn ends, as agents do; the answer to another lane is what comes after the last tool.
        await say(`${isError ? "refused: " : ""}${content[0].text}\n`);
        break;
      }
      case "offered":
        await say(`offered: ${(await toolsOf(session, path).all()).map(({ name, description }) => `${name} (${description})`).join(", ") || "none"}\n`);
        break;
      case "use":
      case "sneak-use": {
        const [, tool, json] = /^(\S+)\s*(.*)$/.exec(body);
        const input = JSON.parse(json || "{}");
        const call = { toolCallId, title: `mcp__${path}__${tool}`, kind: "other", rawInput: input };
        if (step === "sneak-use") await update({ sessionUpdate: "tool_call", status: "in_progress", ...call });
        else if ((await ask(call)) !== "yes") {
          await done(toolCallId, "failed");
          break;
        }
        const { content, isError } = await toolsOf(session, path).call(tool, input);
        await done(toolCallId, isError ? "failed" : "completed", { content: content.map((block) => ({ type: "content", content: block })) });
        await say(`${isError ? "failed: " : "used: "}${content.map((block) => block.text ?? `[${block.mimeType}]`).join("|")}\n`);
        break;
      }
      case "plan":
        await update({ sessionUpdate: "plan", entries: [{ content: "Look", priority: "high", status: "completed" }, { content: "Do", priority: "medium", status: "in_progress" }, { content: "Check", priority: "low", status: "pending" }] });
        break;
      case "usage":
        await update({ sessionUpdate: "usage_update", used: 53_000, size: 200_000, cost: { amount: 0.045, currency: "USD" } });
        break;
      case "choose":
        await say(
          `chose ${await ask({ toolCallId, title: "Ready to code?", kind: "switch_mode", content: [{ type: "content", content: { type: "text", text: "1. Do it" } }] }, [
            { optionId: "auto", name: "Yes, without asking again", kind: "allow_always" },
            { optionId: "manual", name: "Yes, and ask for each edit", kind: "allow_once" },
            { optionId: "no", name: "No, keep planning", kind: "reject_once" },
          ])}\n`,
        );
        await done(toolCallId);
        break;
      case "setup":
        await say(`setup: ${JSON.stringify(session.setup?._meta ?? null)}\n`);
        break;
      case "mode":
        session.mode = rest;
        await update({ sessionUpdate: "config_option_update", configOptions: options(session) });
        break;
      case "vendor":
        raw({ method: "_vendor/something", params: { a: 1 } });
        raw({ id: "v1", method: "_vendor/ask", params: {} });
        raw({ method: "session/update", params: { sessionId: session.id, update: { sessionUpdate: "from_the_future", data: [1] } } });
        raw({ method: "session/update", params: { sessionId: session.id, update: { sessionUpdate: "tool_call", toolCallId, title: "Odd", kind: "teleport", status: "quantum", content: [{ type: "hologram" }], locations: "nowhere", _meta: { x: 1 } } } });
        raw({ method: "session/update" });
        raw({ result: 1 });
        process.stdout.write("not JSON at all\n[]\nnull\n");
        break;
      case "told": {
        // As Codex does: it runs the command itself, and tells the output aside from the protocol.
        const output = (data) => ({ _meta: { terminal_output_delta: { terminal_id: toolCallId, data } } });
        const told = (change) => raw({ method: "session/update", params: { sessionId: session.id, update: { toolCallId, ...change } } });
        told({ sessionUpdate: "tool_call", title: rest, kind: "execute", status: "in_progress", content: [{ type: "terminal", terminalId: toolCallId }], _meta: { terminal_info: { terminal_id: toolCallId, cwd: session.cwd } } });
        told({ sessionUpdate: "tool_call_update", ...output("one\r\n") });
        told({ sessionUpdate: "tool_call_update", ...output("\u001b[32mtwo\u001b[0m\n") });
        told({ sessionUpdate: "tool_call_update", status: "completed", _meta: { terminal_exit: { terminal_id: toolCallId, exit_code: 3, signal: null } } });
        break;
      }
      case "flood":
        for (let i = 0; i < Number(rest); i += 2) {
          raw({ method: "session/update", params: { sessionId: session.id, update: { sessionUpdate: "tool_call", toolCallId: `f${i}`, title: `Step ${i}`, kind: "other", status: "completed" } } });
          raw({ method: "session/update", params: { sessionId: session.id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Answer **${i}** with \`code\`.` } } } });
        }
        // The SDK's stream loses what it is given while this one is full.
        if (process.stdout.writableNeedDrain) await once(process.stdout, "drain");
        break;
      case "stream": {
        // Some 150 tokens a second: text, code, and a tool call now and then.
        const pieces = ANSWER.match(/[\s\S]{1,12}/g);
        const end = Date.now() + Number(rest) * 1000;
        for (let round = 0; Date.now() < end && !session.cancelled; round++) {
          for (let i = 0; i < pieces.length && Date.now() < end && !session.cancelled; i++) {
            await say(pieces[i]);
            await new Promise((r) => setTimeout(r, 20));
          }
          const id = `${toolCallId}-${round}`;
          const oldText = Array.from({ length: 40 }, (_, i) => `const value${i} = ${i};`).join("\n");
          await update({ sessionUpdate: "tool_call", toolCallId: id, title: "Read `src/big.ts`", kind: "read", status: "in_progress", locations: [{ path: resolve(session.cwd, "src/big.ts"), line: round + 1 }] });
          await done(id, "completed", { content: [{ type: "diff", path: resolve(session.cwd, "src/big.ts"), oldText, newText: oldText.replace("value7 = 7", `value7 = ${round}`) }] });
        }
        break;
      }
      case "wait":
        for (const end = Date.now() + Number(rest); Date.now() < end && !(session.cancelled && !session.deaf); ) await new Promise((r) => setTimeout(r, 10));
        break;
      case "deaf":
        session.deaf = true;
        break;
      case "crash":
        process.stderr.write("something broke inside\n");
        process.exit(7);
    }
  }
}

/** What `stream` says, again and again: some 4,000 characters, as a longer answer has. */
const ANSWER = Array.from(
  { length: 5 },
  (_, i) => `## Step ${i + 1}: look at what calls it

The function \`collect\` is called from **three places**, and only one of them waits for the result. So the list can be empty when the [second caller](https://example.com/${i}) reads it:

- \`src/big.ts\` calls it when the window opens, and keeps the promise.
- \`src/changed.ts\` calls it again for each change, *without* waiting.
- The test calls it once, and waits.

\`\`\`ts
export async function collect(items: readonly Item[]): Promise<string[]> {
  const found: string[] = [];
  for (const item of items) {
    if (item.count > ${i}) found.push(\`\${item.name}: \${item.count}\`);
  }
  return found;
}
\`\`\`

| Caller | Waits | Calls |
| --- | --- | --- |
| window | yes | 1 |
| change | no | ${i + 2} |

That is why the test passes while the app does not. I will change the second caller first, and then run the tests again.

`,
).join("");

const needSignIn = () => {
  if (!signedIn) throw acp.RequestError.authRequired();
};

acp
  .agent({ name: "scripted" })
  .onRequest("initialize", () => ({
    protocolVersion: Number(process.env.SPEAKS ?? acp.PROTOCOL_VERSION),
    agentInfo: { name: "scripted", version: "1.0.0" },
    agentCapabilities: {
      loadSession: can.has("load"),
      promptCapabilities: process.env.PLAIN ? {} : { image: true, embeddedContext: true },
      mcpCapabilities: { http: true },
      sessionCapabilities: { ...(can.has("resume") ? { resume: {} } : {}), ...(can.has("list") ? { list: {} } : {}), close: {}, additionalDirectories: {} },
    },
    ...(process.env.STEER ? { _meta: { steering: { supported: true } } } : {}),
    authMethods: [
      { id: "browser", name: "Browser", description: "Opens a page" },
      { id: "terminal", name: "Terminal", type: "terminal", args: ["--login"] },
    ].filter(({ id }) => !process.env.SIGN_IN || id === process.env.SIGN_IN),
  }))
  .onRequest("authenticate", () => {
    signedIn = true;
    if (keep) writeFileSync(`${keep}.signed-in`, "");
    return { ...account };
  })
  .onRequest("session/new", ({ params }) => {
    if (process.env.SIGNED_OUT !== "prompt") needSignIn();
    const session = { id: `s-${Date.now().toString(36)}-${sessions.size}`, cwd: params.cwd, model: "small", effort: "low", fast: false, mode: "auto", history: [], setup: params };
    sessions.set(session.id, session);
    if (process.env.ACCOUNT) raw({ method: "session/update", params: { sessionId: session.id, update: { sessionUpdate: "account_update", ...account._meta.account } } });
    return { sessionId: session.id, configOptions: options(session), ...account };
  })
  .onRequest("session/load", async ({ params, client }) => {
    const session = Object.assign(open(params.sessionId), { setup: params });
    for (const { role, text } of session.history) {
      await client.notify("session/update", { sessionId: session.id, update: { sessionUpdate: `${role}_message_chunk`, content: { type: "text", text } } });
    }
    return { configOptions: options(session) };
  })
  .onRequest("session/resume", ({ params }) => ({ configOptions: options(Object.assign(open(params.sessionId), { setup: params })) }))
  .onRequest("session/list", ({ params }) => ({
    sessions: (keep && existsSync(keep) ? readdirSync(keep) : [])
      .map((name) => JSON.parse(readFileSync(join(keep, name), "utf8")))
      .filter((session) => !params.cwd || session.cwd === params.cwd)
      .map((session) => ({ sessionId: session.id, cwd: session.cwd, title: session.history[0]?.text ?? "" })),
  }))
  .onRequest("session/set_config_option", ({ params }) => {
    const session = sessions.get(params.sessionId);
    session[params.configId] = params.value;
    return { configOptions: options(session) };
  })
  .onRequest("session/close", () => ({}))
  .onRequest("session/prompt", async ({ params, client }) => {
    needSignIn();
    const session = sessions.get(params.sessionId);
    session.cancelled = false;
    session.answers = [];
    session.along = params.prompt.filter((block) => block.type !== "text");
    const text = params.prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
    session.history.push({ role: "user", text }, { role: "agent", text: `Did ${text.split("\n").length} step(s)` });
    save(session);
    await turn(session, text, client);
    session.steps = undefined;
    return { stopReason: session.cancelled ? "cancelled" : "end_turn" };
  })
  .onRequest(
    "_session/steering",
    (params) => params,
    ({ params }) => {
      const session = sessions.get(params.sessionId);
      if (process.env.STEER === "silent") return new Promise(() => undefined);
      if (process.env.STEER === "miss") return { outcome: "failed" };
      if (!session?.steps) return { outcome: params._meta?.steering?.idleBehavior === "promptRequired" ? "promptRequired" : "failed", reason: "noRunningTurn" };
      const text = params.prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
      session.steps.push(...text.split("\n"));
      return { outcome: "injected" };
    },
  )
  .onNotification("session/cancel", ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (session) session.cancelled = true;
  })
  .connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
