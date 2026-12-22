# Agent host

Part of the [architecture](architecture.md). `src/agent-host/` has AI coding agents over ACP: the registry and the installed agents, sessions, transcripts, and what an agent may do. It draws nothing.

`src/agent-host/` is built around a session (`AgentSession`): one thread, one process of an agent, one transcript. The Agents view and the Harness in `src/workbench/agents/` only draw it, and both draw the same sessions (ARC-5). So **what happened belongs in `src/agent-host/`, and only how it looks in the workbench.**

**The protocol stays in `protocol/`.** `types.ts` describes a connection without a version, in the shape of ACP 2: a turn ends with an event. `connect.ts` agrees on a version, and `v1.ts` translates. A `v2.ts` goes next to it. Agents send more than the protocol has, so everything that comes in is read leniently (`read.ts`): what is unknown or malformed is left out, never an error. The official SDK is used for its types and in the tests; the app ships without it.

**Nothing about one vendor in the code.** What differs is data in `profiles.ts`: which agents of the registry belong to the four profiles, how each is made to ask, and which folders have its settings, which are guarded. `src/architecture.node.test.ts` finds the name of a vendor anywhere else in the code. Models, efforts and modes are whatever the agent advertises.

**Who decides.** An agent has permission modes of its own, and some start in one that does not ask. So there are two sides:

1. The session holds the agent in a mode that asks (`holdAskMode`, with `ASKING` from `profiles.ts`), whatever the user's own setup of that agent says. Where a setting of the agent's has the last word all the same, as with Antigravity, the profile names it as `setting`, and the thread says that the agent decides itself. **Check this with the real agent when you add a profile:** look at whether it asks before its first edit, and not only at what its modes are called.
2. `permissions.ts` says what happens with a request in Ask, Accept Edits and Bypass. `operations.ts` finds out what the request is about: its kind, its command, and its targets with symbolic links resolved. **What lies outside the workspace asks in Ask and Accept Edits.** Bypass asks for nothing, as the agents' own modes that do not ask do. It is there only in a folder the user trusts, and `ended()` marks nothing that the mode allowed. A thread keeps its mode in its meta, and a new one begins in the mode picked last (`AgentServices.lastMode`). Both are applied only in a trusted workspace. `setMode` is the user's pick and is remembered for new threads; the session's own changes back to Ask use `changeMode`, which is not.

The agent's file and terminal requests go through the same decision. If no request was allowed that covers them, the session asks on the agent's behalf. **So do the tools that this app has for agents**, those of lanes and of extensions: they go through `session.useTool`, which looks whether the agent asked for this very use, and asks if it did not. A tool that only looks, such as `list_lanes`, uses `runTool`, which records it and asks nothing. Files are written with `replaceFileText` of the editor core, so an agent's edit can be undone in an open editor. What an agent does with its own tools and without asking cannot be prevented, only noticed: `ended()` marks the tool call.

**Text from an agent is not trusted.** Markdown goes through Monaco's renderer, which removes HTML, and pictures are not loaded. Paths and commands are drawn with `ExactText`, which shows characters that hide or reorder text.

**What an agent changed** is found out by `recorder.ts` and kept by `changes.ts`, in the transcript's log. An agent may write through this app, with tools of its own or with a command, so there are three ways:

- `writeTextFile` knows the texts before and after.
- For an edit, delete or move, the files are read before the request is answered, and again when the call ends. If the call is heard of only afterwards, the text before comes from its diff.
- For a command, two snapshots of the working copy are compared (`git_snapshot.rs`). They have an index and an object folder of their own, so the user's `.git` is never written to.

`ChangedFile` has the text before the first change that is not reviewed, and the text after the last. What is open for review is the difference between that first text and the present one. What the user types is carried into the first text with `merge3`, so that it does not count as the agent's. Accepting, rejecting and undoing a turn are in `review.ts`. They change files through `setFileText` of the editor core.

**In the editor**, `review/inlineDiff.ts` draws a diff in a Monaco editor, in either direction: an agent's changes are in the text already, and those that inline assist proposes are not.

**Where a thread works.** `session.home` is the workspace folder a thread belongs to, and `session.folder` is where its agent works: the same folder, or that folder in its worktree (`worktrees.ts`). `roots()` is the boundary for permissions. For a thread with a worktree it is the worktree alone. Paths of the workspace go through `placeOf()` before they are sent.

**What a session is told next** goes through `submit()`, whoever says it: the user, another lane, or this app when it asks for a handoff. It is sent, offered to the running turn (`connection.steer`, if the agent has it) or put into the session's `PromptQueue`. Only one thing is sent at a time, and the next goes out once the turn before has ended and its state is cleared. An offer that the agent did not take goes back to the head of the queue. A steered message is logged when the agent has taken it, not before.

**The Harness** is a list of sessions. `harness.ts` has which threads are lanes, their names, the active one, and which of them share files. It keeps nothing about what a thread does. The page is in `workbench/agents/harness/`. It and the Agents view are two views of one session (ARC-5): what is between the header and the box to write in is drawn by `workbench/agents/ThreadBody.tsx` for both. Because one thread can be on screen twice, **nothing of a view may be kept per thread only**: use ids of their own for DOM elements, and say which composer a focus request is for.

**Lanes speak to each other** (HAR-8) in three parts:

1. `platform/lane_tools.rs` moves lines. The agent starts the app's own binary with `--lane-tools`, as a stdio tool server, since every ACP agent must accept that kind. This relay connects to a listener on the loopback interface. Its first line is a random token that only this session's agent was given, so no lane can speak for another.
2. `ownServer.ts` is an MCP server of this app's own behind that. `laneTools.ts` gives it `list_lanes` and `send_message`. Every session gets it, but it offers tools only while the session is a lane.
3. `laneMessages.ts` has the rules: who waits for whom, whose answer goes where, and what is refused. **Sending never blocks the sender's turn.** The answer is what the other lane says at the end of its turn, so no agent has to remember to reply. Every way in which a turn can end has to end the wait, too: an error, a stop, a deleted thread, a message removed from the queue.

A turn that another lane began has `limit`, a permission mode that it cannot go beyond. `session.rights` is the stricter one of that and the user's choice. **Ask `rights` what a session may do, not `mode`.**

`laneText.ts` has the words that go before such a message, so that an agent knows it is not the user's. The transcript keeps the sender (`from`) and shows the message without those words.

**Reviews** (`laneReview.ts`, HAR-9) and **handoffs** (`handoffs.ts`, HAR-10) are made of the same messages. A review is an exchange with a diff in it, limited to Ask on both sides. A handoff is a question to the session's own agent, and its answer is kept as a file.

**Inline assist** (`assist.ts`) is a conversation of its own, not an `AgentSession`: in no list, with no transcript and no modes. It answers every request itself. Reading in the workspace is allowed and all else is refused, and the edit in a refused request becomes the proposal. `assistText.ts` has the prompt and reads the answer. The requests of extensions (`modelRequests.ts`) work in the same way. What agents do in either goes into `sideRecord.ts`, which keeps the actions and nothing that was said (SEC-6).

**Transcripts** are logs of records (`Record_`), one per line, and are read back by applying them again. Adding a kind of record is fine, changing one is not: old logs must stay readable. Never log the protocol's messages: agents send account details in them. What an agent does (tool calls, decisions, accesses) is written at once, and its text at most once a second. `appendLog.ts` keeps lines that cannot be written and tries again with the next ones, and Rust takes back half a write, so nothing is missing and nothing is there twice.

**Installing** (`platform/agents/`): archives are checked against the registry's SHA-256 and unpacked into an empty folder, with nothing outside it. A package of npm or uv must be a name with one exact version, or the registry's entry is not used. For npm, `npm install --package-lock-only` first finds out what belongs to the package, with no script run. Every package in that lock file needs the checksum of npm's registry, and then `npm ci` installs exactly those and compares them. **npm makes up a checksum itself for a package from a plain address**, so dependencies that name one count as unchecked. uv is not known to check anything by itself, so its packages always count as unchecked. What cannot be checked fails with `ENOCHECKSUM` until the user has agreed (SEC-5). Install scripts get a temporary home folder. `installed.json` names the version in use and is replaced atomically. An old version stays until no process runs from it.

**Updates come by themselves** (UPD-2, `workbench/agents/agentUpdates.ts`), by the same way as with **Update** on the page, but with nobody there to agree to anything. So what cannot be checked is left for the user, also if they agreed to it for an earlier version. Before a window tries a version it writes that into `state.json` (`agentUpdates`). That keeps the other windows from it, and one that fails is not tried again for a day. As an update can come at any moment, **do not keep a launch plan while the user is asked something**: the version that it names may be gone by then.

To try things without an account, add `testing/scriptedAgent.mjs` as a custom agent. Its header lists what it can be told to do.

## Workspace trust

`workspaceTrusted` in `src/workbench/trust/trust.ts` is the one answer to whether this window's folders are trusted. It is a signal, and what depends on it follows at once, in both directions. Rust only keeps the list (`trust.json`).

**Anything new that runs a program because a file in the workspace says so must ask first:** `requestTrust(reason)` if the user started it, or `workspaceTrusted` if nobody did. A setting that can name a program gets `restricted: true` in its schema. `Configuration.restrict` then ignores the workspace's value.

**Agents read settings of their own from the folder** (SEC-2): hooks, tool servers and rules that allow things. `AgentHost.launchPlan` is the one way to start an agent, for threads, inline assist, extensions, signing in and lists of sessions. In a workspace that is not trusted it adds what `untrusted` in `profiles.ts` says for the agent, variables or `_meta` of the session, so that it leaves those settings alone. An agent without such an entry has `heedsFolder`, and the user is asked before it starts. **An entry must be tried with the real agent:** put a hook and a tool server that make a file into a scratch folder, open a session with and without it, and look at which files are there. Try folders around the open one too, as Codex trusts a folder if the repository around it is trusted. When trust ends, every agent that runs is stopped, because it has read the folder's settings already.

**A command that answers for the user** gets `userOnly`, such as "Allow Once". `runForOthers` refuses it to extensions, tasks and links, which could otherwise say yes to what an agent asks (SEC-1). Whoever runs a command that is named by something else than the user uses `runForOthers`.

A layer's forbidden settings are removed from the values after a file is read (`parseSettings`), not matched against its keys, because `"git": { "path": … }` means the same as `"git.path"`.
