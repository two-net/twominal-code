# Tests and speed

Part of the [architecture](architecture.md).

## Tests

- **Front end:** vitest, next to the code (`*.test.ts`). Tests named `*.node.test.ts` start real programs, such as the scripted agent, and are type-checked with `tsconfig.node.json`.
- **Rust:** unit tests in each module, run on temporary folders and repositories.

`npm run check`, `npm test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test` must all pass before each commit.

`.github/workflows/check.yml` runs them on macOS, Windows and Linux, as well as `npm run crash`, `features`, `agents -- scripted` and `access` with the app that the installer has put there (`TWOMINAL_APP`). It keeps pictures of the screen and the installers with each run, and the log of the app if a check fails. The app for these is built with less optimization than the installers, as that takes minutes less. It all runs when a tag is pushed. A `*.test.ts` file has a window that is only simulated, where the editor takes the system for macOS. What depends on the system belongs into a `*.node.test.ts` file, or sets the system itself. There, a path that the app gives back is spelled as the system does it, so a test makes its own with `join` or `Uri.file(…).fsPath`, not as `"/work/a.txt"`.

On Linux without a screen, `scripts/on-a-screen.sh npm run crash` gives the app one in memory.

`npm run perf` (`scripts/perf/`) measures the targets of SRS 5.1 in the real app. `run.mjs` builds it with `VITE_PERF`, under a name and with folders of its own. For each scenario it makes a project, settings and sessions (`data.mjs`), starts the app with a `perf.json` in the project that says what to do, and judges what comes back (`report.mjs`). `app.mjs` has what starts and ends that app. In the window, `src/perf/` does what a user does: it opens files, presses keys, turns the wheel, and notes when each frame was drawn. `main.tsx` loads it only in that build, so the released app has nothing of it. A key counts from when a worker says it is due, not from when the page gets to it, so a page that is busy cannot hide how late it is. Use at rest is counted from outside, as the processor time of all processes that belong to the app.

`npm run crash` (`scripts/crash/run.mjs`) uses the same build to check SRS 5.2. The page (`src/perf/crash.ts`) works as a user does, and the script ends the app with `SIGKILL`, or a process of it that the page names. Then the app starts again, or the page is loaded again, and says what it has. After a `SIGKILL` the system still writes what it was given, so this says nothing about a power loss. For REL-3, the app starts with no way to another computer: in `sandbox-exec` on macOS, and in a network namespace of its own on Linux. Windows has nothing that is as simple, so this is left out there. The system then refuses a route at once, as it does without a network; a network that comes and goes is tried in `network.test.tsx` only.

`npm run features` (`scripts/features/run.mjs`, `src/perf/features.ts`) tries in the same build what a simulated window cannot show: sizes, places, colours and fonts as they are drawn, folders and Git as they are on the disk, terminals, and motion. The page uses commands, keys and the mouse, and looks at what is drawn. The script looks at the disk and at Git afterwards. On GitHub (`CI`), what fails is tried once more, with a warning in the run if it passes then, and the appearance has more than a second to change: the computers there are slow. Wait for what has to happen with `until`, not for a time.

`npm run agents` (`scripts/agents/run.mjs`, `src/perf/agents.ts`) has agents go through the scenario of SRS §7: install, sign in, prompt, approve, review, accept, and a message between two lanes. With the real agents somebody has to sign in, so it runs by hand before a release. `npm run agents -- scripted` does the same with `scriptedAgent.mjs` and needs nobody. The page allows only the edit that it asked for, reads inside its project, and the one message, and refuses the rest. An agent passes if the file is then as it should be, only that file is in the review, and it has asked before. `APART` in the script says how each agent is kept apart from what the user has set up for it; try a new one before you write it there.

**Every M requirement has a test** (SRS §7). A test names what it is for at the end of its title, as `"… (WB-5)"`, or in Rust in a comment right above `#[test]`. `scripts/acceptance/runs.json` says it for the programs above. `npm run accept -- WB-5` lists them, and `src/acceptance.node.test.ts` fails if a requirement has none or if [acceptance.md](acceptance.md) is out of date. Then run `npm run accept -- --docs`.

## Speed

The targets are in SRS 5.1, and `npm run perf` measures them (see [Tests](#tests)). The last results are in [performance.md](performance.md). What keeps the window quick:

- **Nothing that grows with a file happens on the page's thread.** Change bars are compared in a worker (`scm/comparing.worker.ts`, with the client in `scm/comparison.ts`). It keeps Git's lines, so only the text goes there. A result for a text that has changed since is thrown away.
- **A text is read in pieces.** `textBytes` (`editor-core/textBytes.ts`) turns a model into UTF-8 from a snapshot and lets keys in between. Backups use it: one line of JSON says whose the backup is, and the text follows as it is, so neither side has to parse 50 MB. Backups of one editor are written one after the other.
- **Of a transcript, only a range is drawn** (`agents/TranscriptView.tsx`): its end, or what is around the place the user scrolled to. Scrolling adds a few entries per frame on one side and drops others on the far one, and the entry in view stays where it is. So an entry can be drawn anew at any time: what the user opened in it belongs in `useChoice`, not in `useState`.
- **A command that reads folders or files is `async` and uses `spawn_blocking`.** Tauri runs other commands on the app's main thread, and while that is busy no window draws a frame. The page does not notice, as its own timers go on. `watch_start` is an example: on Linux it first walks every folder in the workspace.
- **Terminal output is gathered for 8 ms** (`forward` in `terminal.rs`), because each message costs the page the same, whatever its size. The first piece after a pause goes at once. If the page cannot keep up, the program has to wait.
- **At rest, nothing looks whether something happened.** The end of a process is waited for (`Ending` in `platform/child.rs`), not polled. And WebKit animates the caret of the text box with the focus, also of the unseen ones that Monaco and xterm take keys in. So after 10 seconds without input, `motion/hiddenCaret.ts` selects an invisible character there instead, and puts everything back before the next input arrives. It does nothing while a screen reader is on.
