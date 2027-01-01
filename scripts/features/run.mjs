// The features run (SRS §3.2, §3.3 and §3.5): starts the app and uses what
// only a real window has, or shows: the parts of the workbench, files,
// terminals, Git, settings, the appearance, ligatures and motion.
//
//   npm run features                     everything
//   npm run features -- files fonts      only these
//   npm run features -- --no-build       with the app that was built last
//
// It uses the same build of the app as `npm run perf`, with folders of its
// own (scripts/perf/app.mjs). The page does what a user does, and looks at
// what is drawn (src/perf/features.ts). Here is what comes from outside:
// the project, other people's changes, and a look at the disk and at Git.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { build, cache, clear, command, data, end, fresh, keepTraces, logs, open, ours, picture, sleep, spelled, userFolder } from "../perf/app.mjs";
import { makeVsix, source } from "../perf/data.mjs";
import { makePdf } from "../perf/pdf.mjs";

const args = process.argv.slice(2);
const named = args.filter((arg) => !arg.startsWith("--"));
/** GitHub's computers are slow, and others use them as well. */
const slow = !!process.env.CI;
const result = join(cache, "features.json");
const [asked, looksVsix] = [`${result}.ask`, `${result}.looks.vsix`];
let project;

function check(holds, what, found) {
  if (!holds) throw new Error(`${what}${found === undefined ? "" : `: ${JSON.stringify(found)}`}`);
}
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const write = (name, text) => writeFileSync(join(project, name), text);
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const git = (...rest) => execFileSync("git", ["-C", project, ...rest], { encoding: "utf8" }).trim();

/** A folder as somebody has it who worked with VS Code there. */
function makeProject() {
  const folder = join(cache, "features");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(join(folder, "src"), { recursive: true });
  mkdirSync(join(folder, ".vscode"));
  project = spelled(realpathSync(folder));
  write(".gitignore", "/perf.json\n/task.txt\n/shell-*.txt\n");
  write("src/files.ts", "export const readFile = async (path: string): Promise<string> => path;\n");
  write("src/big.ts", source(2000));
  write("src/changed.ts", source(200));
  write("scratch.ts", "");
  write("ligatures.ts", "const f = (a) => a !== 1 && a >= 0;\n");
  write("outside.txt", "as it was\n");
  write("goes-outside.txt", "");
  git("init", "-q", "-b", "main");
  for (const [name, value] of [["user.name", "Perf"], ["user.email", "perf@localhost"], ["commit.gpgsign", "false"], ["core.hooksPath", "/dev/null"], ["core.autocrlf", "false"]]) git("config", name, value);
  git("add", "-A");
  git("commit", "-q", "-m", "The project");
}

/** What VS Code keeps in a project (WB-12). */
const VSCODE = {
  "settings.json": { "editor.tabSize": 3, "editor.detectIndentation": false },
  "tasks.json": { version: "2.0.0", tasks: [{ label: "say hello", type: "shell", command: "echo hello > task.txt", presentation: { reveal: "never" } }] },
  "launch.json": { version: "0.2.0", configurations: [{ type: "node", request: "launch", name: "Start the program", program: "${workspaceFolder}/src/files.ts" }] },
  "extensions.json": { recommendations: ["nobody.nothing"] },
};

/** An extension with a page that says what colour is behind it, and with a theme. */
const LOOKS = {
  name: "looks",
  contributes: { commands: [{ command: "looks.background", title: "Background" }], themes: [{ label: "Quiet", uiTheme: "vs", path: "./quiet.json" }] },
  program: `const vscode = require("vscode");
exports.activate = ({ subscriptions }) => subscriptions.push(vscode.commands.registerCommand("looks.background", () => new Promise((done) => {
  const panel = vscode.window.createWebviewPanel("looks", "Looks", vscode.ViewColumn.Active, { enableScripts: true });
  panel.webview.onDidReceiveMessage((colour) => (panel.dispose(), done(colour)));
  panel.webview.html = '<body style="background: var(--vscode-editor-background)"><script>const { postMessage } = acquireVsCodeApi(); setTimeout(() => postMessage(getComputedStyle(document.body).backgroundColor), 300);</script></body>';
})));
`,
  more: { "quiet.json": json({ name: "Quiet", type: "light", colors: { "editor.background": "#ffeeee" }, tokenColors: [] }) },
};

/** A document with an outline and links, as a specification has them. */
const spec = (count) =>
  makePdf({
    pages: Array.from({ length: count }, (_, i) => [`Page ${i + 1}`, "Some text to read.", ...([4, 19, 49].includes(i) ? ["Here is a needle."] : [])]),
    outline: [{ title: "Chapter 1", page: 1, below: [{ title: "About it", page: 2 }] }, { title: "Chapter 2", page: 21 }, { title: "Chapter 3", page: 41 }],
    links: true,
  });
async function pdfs() {
  write("spec.pdf", spec(60));
  write("exotic.pdf", makePdf({ exotic: true }));
  for (const name of ["form.pdf", "copy.pdf"]) write(name, makePdf({ form: true }));
  const text = await look("pdf");
  // As another program reads it.
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const reading = getDocument({ data: new Uint8Array(readFileSync(join(project, "form.pdf"))), verbosity: 0 });
  const found = Object.fromEntries((await (await (await reading.promise).getPage(1)).getAnnotations()).map(({ fieldName, fieldValue }) => [fieldName, fieldValue]));
  await reading.destroy();
  for (const [name, value] of Object.entries({ name: "Ann Example", twice: "both", agree: "Yes", colour: "Blue" })) check(found[name] === value, `The saved form has something else in "${name}"`, found[name]);
  return text;
}

/** Clips with a colour for each second (scripts/perf/video/make.sh). */
const clip = (from, to) => copyFileSync(join(import.meta.dirname, "../perf/video", from), join(project, to));
function videos() {
  for (const name of ["clip.mp4", "clip.m4v", "clip.mov"]) clip("clip.mp4", name);
  for (const name of ["clip.webm", "screen.mp4"]) clip(name, name);
  write("junk.mp4", "This is no video.\n");
  return look("video");
}

/** A folder that is opened while the app runs. */
const OTHER = "features-other";

/** What others do while the app runs, by what the page asks for. */
const OTHERS = {
  outside() {
    write("from-outside.txt", "new\n");
    write("outside.txt", "changed outside\n");
    rmSync(join(project, "goes-outside.txt"));
  },
  settings() {
    const file = join(userFolder, "settings.json");
    writeFileSync(file, json({ ...JSON.parse(readFileSync(file, "utf8")), "editor.lineNumbers": "off" }));
    write(".vscode/settings.json", json({ ...VSCODE["settings.json"], "editor.tabSize": 5 }));
  },
  keys() {
    const key = process.platform === "darwin" ? "shift+cmd+p" : "ctrl+shift+p";
    writeFileSync(join(userFolder, "keybindings.json"), json([{ key, command: "workbench.action.toggleSidebarVisibility" }]));
  },
  pdf() {
    write("spec.pdf", spec(61));
  },
  video() {
    clip("again.mp4", "clip.mp4");
  },
  folder() {
    const other = join(cache, OTHER);
    mkdirSync(other, { recursive: true });
    command(other);
  },
};

/** Starts the app with what the page is to do, and gives what it says. */
async function look(scenario, how) {
  if (ours().length) await end();
  for (const file of [result, asked]) rmSync(file, { force: true });
  open(project, { scenario: `features-${scenario}`, result, slow }, how);
  for (const last = Date.now() + 240_000; ; await sleep(50)) {
    const request = read(asked);
    if (request) {
      OTHERS[request]();
      rmSync(asked);
    }
    const answer = read(result);
    if (answer) {
      const { result: found, error } = JSON.parse(answer);
      if (error) throw new Error(error);
      return found;
    }
    if (Date.now() > last) throw new Error(`The page gives no result. See ${logs}.`);
  }
}

async function files() {
  const text = await look("files");
  check(!existsSync(join(project, "made")) && read(join(project, "src/second.txt")) === "kept", "The files on the disk are others than in the Explorer");
  return text;
}

async function terminal() {
  const { shell, text } = await look("terminal");
  // What the user has set in the system, if they have: Windows has no such setting.
  const { SHELL } = process.env;
  if (process.platform !== "win32" && SHELL) check(basename(shell) === basename(SHELL), "It is not the user's shell", { shell, SHELL });
  return text;
}

async function repository() {
  write("src/changed.ts", source(200).replace("item", "thing"));
  // A picture, which is a larger one now.
  const draw = (icon) => copyFileSync(join(import.meta.dirname, "../../src-tauri/icons", icon), join(project, "drawn.png"));
  draw("32x32.png");
  git("add", "drawn.png");
  git("commit", "-q", "-m", "A picture");
  draw("icon.png");
  // Where the project came from: the Graph shows it, and Sync Changes pushes to it.
  const remote = join(cache, "features-remote.git");
  rmSync(remote, { recursive: true, force: true });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  git("remote", "add", "origin", remote);
  git("push", "-q", "-u", "origin", "main");
  const text = await look("git");
  check(execFileSync("git", ["-C", remote, "log", "-1", "--format=%s", "main"], { encoding: "utf8" }).trim() === "Looked at", "The commit was not pushed");
  rmSync(remote, { recursive: true, force: true });
  check(git("log", "-1", "--format=%s", "main") === "Looked at", "Git does not have the commit");
  check(git("show", "--format=", "--name-only", "main") === "src/files.ts", "Not only the staged file was committed");
  check(git("branch", "--format=%(refname:short)") === "main\nother" && git("branch", "--show-current") === "main", "Git has other branches");
  return text;
}

async function settings() {
  mkdirSync(join(project, ".vscode"), { recursive: true });
  const before = Object.entries(VSCODE).map(([name, value]) => [`.vscode/${name}`, json(value)]);
  for (const [name, text] of before) write(name, text);
  const text = await look("settings");
  for (const [name, text] of before.slice(1)) check(read(join(project, name)) === text, `${name} was changed`);
  return text;
}

/** Quits with three windows, a split and something unsaved, and starts again. */
async function again() {
  const before = await look("leave");
  for (const last = Date.now() + 30_000; ours().length; await sleep(100)) check(Date.now() < last, "The app has not quit");
  const { openedWindows: windows } = JSON.parse(read(join(data, "state.json")));
  check(windows.length === 3 && windows.some(({ target }) => basename(target?.path ?? "") === OTHER), "It does not keep its windows", windows);
  const after = await look("back", { again: true });
  for (const key of Object.keys(before)) check(JSON.stringify(after[key]) === JSON.stringify(before[key]), `After the next start, "${key}" is another`, { before: before[key], after: after[key] });
  check(before.groups.length === 2 && before.unsaved[0] === "// not saved" && before.mode === "light", "There was not enough to bring back", before);
  return "windows, splits, the cursor, what was not saved, the appearance and the theme are back after quitting";
}

const simple = (name) => () => look(name);
/** Everything there is, with what each needs besides what every run has. */
const SCENARIOS = {
  parts: { run: simple("parts") },
  editor: { run: simple("editor") },
  files: { run: files, settings: { "explorer.confirmDragAndDrop": false } },
  terminal: { run: terminal },
  git: { run: repository, settings: { "git.confirmSync": false } },
  settings: { run: settings },
  looks: { run: simple("looks") },
  fonts: { run: simple("fonts") },
  motion: { run: simple("motion") },
  pdf: { run: pdfs },
  video: { run: videos },
  again: { run: again, settings: { "window.restoreWindows": "all" } },
};
const unknown = named.filter((name) => !SCENARIOS[name]);
if (unknown.length) throw new Error(`There is no ${unknown.join(", ")}. There are ${Object.keys(SCENARIOS).join(", ")}.`);

build(args.includes("--no-build"));
makeVsix(looksVsix, LOOKS);
let failed = false;
try {
  for (const name of named.length ? named : Object.keys(SCENARIOS)) {
    process.stdout.write(`${name}... `);
    // There, what fails gets a second try. What is broken fails again, and what was only late does not cost a release.
    for (let tries = slow ? 2 : 1, first; tries; ) {
      try {
        await end();
        makeProject();
        const { run, settings } = SCENARIOS[name];
        await fresh(project, settings);
        console.log(`${await run()}.`);
        picture(`features-${name}`);
        if (first) console.log(`::warning::"${name}" passed only at the second try. At first: ${first}`);
        break;
      } catch (error) {
        console.log(`FAILED. ${error.message}`);
        keepTraces(`features-${name}`);
        first = error.message.split("\n", 1)[0];
        if (--tries) process.stdout.write(`${name}, once more... `);
        else failed = true;
      }
    }
  }
} finally {
  await end();
  for (const file of [result, asked, looksVsix]) rmSync(file, { force: true });
  clear({ keepLogs: true });
}
process.exit(failed ? 1 : 0);
