// The app that `npm run perf` and `npm run crash` run: built as it is
// released, but under another name and with folders of its own, so it touches
// neither your settings nor the app you use. In this build the page can do by
// itself what a user does (src/perf/).

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const root = join(here, "../..");
export const cache = join(root, "node_modules/.cache/twominal/perf");
const config = JSON.parse(readFileSync(join(here, "tauri.json"), "utf8"));
const release = join(root, "src-tauri/target/release");

const { env, platform } = process;
const own = (folder) => join(folder, config.identifier);
const library = (folder) => own(join(homedir(), "Library", folder));
/** Where that app is, and where it keeps its files. Nothing but these runs use them. */
const PLACES = {
  darwin: () => ({
    bundles: ["--bundles", "app"],
    binary: join(release, `bundle/macos/${config.productName}.app/Contents/MacOS/twominal-code`),
    user: library("Application Support"),
    data: library("Application Support"),
    logs: library("Logs"),
    others: [library("Caches"), library("WebKit")],
  }),
  linux: () => {
    const data = own(env.XDG_DATA_HOME || join(homedir(), ".local/share"));
    const resources = join(cache, "app/lib", config.productName);
    return { bundles: ["--no-bundle"], binary: join(cache, "app/bin/twominal-code"), resources, user: own(env.XDG_CONFIG_HOME || join(homedir(), ".config")), data, logs: join(data, "logs"), others: [own(env.XDG_CACHE_HOME || join(homedir(), ".cache"))] };
  },
  win32: () => {
    const local = own(env.LOCALAPPDATA);
    return { bundles: ["--no-bundle"], binary: join(cache, "app/twominal-code.exe"), resources: join(cache, "app"), user: own(env.APPDATA), data: own(env.APPDATA), logs: join(local, "logs"), others: [local] };
  },
};
if (!PLACES[platform]) throw new Error(`This does not run on ${platform}.`);
const { bundles, resources, user, data, logs, others, ...built } = PLACES[platform]();
/** The app. `TWOMINAL_APP` names one that was installed from the packages of this build (.github/workflows/check.yml). */
const binary = env.TWOMINAL_APP || built.binary;
/** Where its settings and keys are. */
const userFolder = join(user, "User");
export { binary, data, logs, userFolder };
const windows = platform === "win32";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Builds it, unless `last`: then the one that was built last has to do. */
export function build(last) {
  mkdirSync(cache, { recursive: true });
  if (!last && !env.TWOMINAL_APP) {
    console.log("Building the app...");
    const tauri = join(root, "node_modules/@tauri-apps/cli/tauri.js");
    const built = spawnSync(process.execPath, [tauri, "build", ...bundles, "--config", join(here, "tauri.json")], { cwd: root, stdio: "inherit", env: { ...env, VITE_PERF: "1" } });
    if (built.status !== 0) process.exit(1);
    if (resources) {
      // Out of the folder into which the app itself is built as well, as it would be installed.
      rmSync(join(cache, "app"), { recursive: true, force: true });
      mkdirSync(dirname(binary), { recursive: true });
      for (const name of ["twominal-code", "twc"]) cpSync(join(release, windows ? `${name}.exe` : name), join(dirname(binary), windows ? `${name}.exe` : name));
      cpSync(join(release, "resources"), join(resources, "resources"), { recursive: true });
    }
  }
  if (!existsSync(binary)) throw new Error(`There is no app in ${binary}. Run this without --no-build.`);
}

/** Runs a line of PowerShell. */
const powershell = (line) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", line], { encoding: "utf8", maxBuffer: 2 ** 26 });

/** Processes that run now: number, parent, processor time in seconds, and program. On Windows also what it was started with. */
export function processes() {
  if (windows) {
    const found = JSON.parse(powershell("Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, KernelModeTime, UserModeTime, Name, ExecutablePath, CommandLine | ConvertTo-Json -Compress"));
    return found.map((one) => ({ pid: one.ProcessId, parent: one.ParentProcessId, time: (one.KernelModeTime + one.UserModeTime) / 1e7, program: one.ExecutablePath ?? one.Name, line: one.CommandLine ?? "" }));
  }
  if (platform === "linux") {
    return readdirSync("/proc").flatMap((pid) => {
      if (!/^\d+$/.test(pid)) return [];
      try {
        // After the name in brackets, which may have anything in it: the state, the parent, and from the 12th on the times.
        const fields = readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ");
        // A process that has ended and was not asked for its result yet runs no program.
        if (fields[0] === "Z") return [];
        return [{ pid: Number(pid), parent: Number(fields[1]), time: (Number(fields[11]) + Number(fields[12])) / 100, program: readlinkSync(`/proc/${pid}/exe`) }];
      } catch {
        // It has just ended, or belongs to somebody else.
        return [];
      }
    });
  }
  const seconds = (time) => time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return execFileSync("ps", ["-axo", "pid=,ppid=,time=,comm="], { encoding: "utf8", maxBuffer: 2 ** 26 })
    .split("\n")
    .flatMap((line) => {
      const [, pid, parent, time, program] = /^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/.exec(line) ?? [];
      return pid ? [{ pid: Number(pid), parent: Number(parent), time: seconds(time), program }] : [];
    });
}
const same = (one, other) => (windows ? one.toLowerCase() === other.toLowerCase() : one === other);
export const isOurs = ({ program }) => same(program, binary);
export const ours = () => processes().filter(isOurs);
/** The parts of the system's web views, of any app. Elsewhere they are children of their app. */
export const isWebKit = ({ program }) => /\/com\.apple\.WebKit\.[A-Za-z.]+$/.test(program);

/** The processes of the app's pages. */
export function pagesOf(app) {
  const all = processes();
  if (platform === "linux") return all.filter(({ parent, program }) => parent === app && program.endsWith("/WebKitWebProcess")).map(({ pid }) => pid);
  if (windows) {
    const browsers = new Set(all.filter(({ parent, program }) => parent === app && /msedgewebview2\.exe$/i.test(program)).map(({ pid }) => pid));
    return all.filter(({ parent, line }) => browsers.has(parent) && line.includes("--type=renderer")).map(({ pid }) => pid);
  }
  // Other apps have such processes, too: the system knows whose each is.
  const pages = all.filter((one) => isWebKit(one) && one.program.endsWith("WebContent"));
  const script = "import ctypes,sys\nf=ctypes.CDLL(None).responsibility_get_pid_responsible_for_pid\nprint(*[f(int(pid)) for pid in sys.argv[1:]])";
  const owners = execFileSync("/usr/bin/python3", ["-I", "-c", script, ...pages.map(({ pid }) => String(pid))], { encoding: "utf8" }).trim().split(" ").map(Number);
  return pages.filter((_, i) => owners[i] === app).map(({ pid }) => pid);
}

export function kill(pid, signal = "SIGKILL") {
  try {
    process.kill(pid, signal);
  } catch {
    // It has just ended.
  }
}

/**
 * The same, and waits until nothing is left of it. One that waits for the
 * disk stays until it has its answer, and so long the system still knows the
 * app by its name: one that starts meanwhile takes itself for the second.
 */
export async function killed(pid) {
  kill(pid);
  for (let i = 0; i < 600; i++, await sleep(50)) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
  }
  throw new Error(`The process ${pid} does not end.`);
}

/** Ends the app that these runs have started. */
export async function end() {
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    for (const { pid } of ours()) kill(pid, signal);
    for (let i = 0; i < 50 && ours().length; i++) await sleep(100);
  }
  // What it started ends after it.
  await sleep(500);
}

/** What sandbox-exec lets a program do: everything but reaching another computer. */
const NO_NETWORK = '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))';
/** What starts a program without a network. Windows has nothing for that. */
const OFFLINE = {
  darwin: ["/usr/bin/sandbox-exec", "-p", NO_NETWORK],
  linux: ["unshare", "--map-current-user", "--keep-caps", "--net", "sh", "-c", 'ip link set lo up && exec "$0" "$@"'],
};
export const canBeOffline = platform in OFFLINE;

/** Runs its command for the terminal. */
export const command = (...args) => execFileSync(join(dirname(binary), windows ? "twc.exe" : "twc"), args);

/**
 * Starts it with a folder, as `twc` does, or with `opened` instead of that.
 * `task` is for src/perf/measure.ts in the window with the folder. `offline`:
 * without a network, also for all that it starts. `twc`: with the command for
 * the terminal. `again`: with nothing, so the last windows come back. Gives
 * the web processes that were there before.
 */
export function open(project, task, { opened = project, offline = false, twc = false, again = false } = {}) {
  writeFileSync(join(project, "perf.json"), JSON.stringify(task));
  const before = new Set(platform === "darwin" ? processes().filter(isWebKit).map(({ pid }) => pid) : []);
  const paths = again ? [] : [opened];
  if (twc) command(...paths);
  else if (platform === "darwin" && !offline) execFileSync("/usr/bin/open", ["-n", dirname(dirname(dirname(binary))), "--args", ...paths]);
  else {
    const [program, ...args] = [...(offline ? OFFLINE[platform] : []), binary, ...paths];
    spawn(program, args, { detached: true, stdio: "ignore" }).unref();
  }
  return before;
}

const PICTURE = {
  darwin: (file) => execFileSync("/usr/sbin/screencapture", ["-x", file]),
  linux: (file) => execFileSync("import", ["-window", "root", file]),
  win32: (file) => powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $at = [Windows.Forms.SystemInformation]::VirtualScreen; $picture = New-Object Drawing.Bitmap $at.Width, $at.Height; [Drawing.Graphics]::FromImage($picture).CopyFromScreen($at.Location, [Drawing.Point]::Empty, $at.Size); $picture.Save('${file}')`),
};
/** Takes a picture of the screen, if there is a folder for that: only where the screen is nobody's. */
export function picture(name) {
  if (!env.TWOMINAL_PICTURES) return;
  mkdirSync(env.TWOMINAL_PICTURES, { recursive: true });
  try {
    PICTURE[platform](join(env.TWOMINAL_PICTURES, `${name}.png`));
  } catch (error) {
    console.warn(`There is no picture of ${name}: ${error.message}`);
  }
}

/** A check has failed: keeps the screen and the app's log, if there is a folder for pictures. */
export function keepTraces(name) {
  picture(`${name}-failed`);
  if (env.TWOMINAL_PICTURES && existsSync(logs)) cpSync(logs, join(env.TWOMINAL_PICTURES, `${name}-failed-logs`), { recursive: true });
}

/** Removes all that it has kept, or all but its log. */
export function clear({ keepLogs = false } = {}) {
  const folders = [...new Set([user, data, ...others])];
  // What the web view has open is free a moment after its end.
  const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  for (const folder of folders) {
    if (!existsSync(folder)) continue;
    if (keepLogs) for (const name of readdirSync(folder)) if (join(folder, name) !== logs) remove(join(folder, name));
    if (!keepLogs) remove(folder);
  }
  if (!keepLogs) remove(logs);
}

/** A path as the app spells it (docs/platform.md): with a small letter for the drive. */
export const spelled = (path) => (windows ? path.replace(/^[A-Z]:/, (drive) => drive.toLowerCase()) : path);

/** An agent that does what its prompts say. */
export const AGENT = { name: "Scripted", command: process.execPath, args: [join(root, "src/agent-host/testing/scriptedAgent.mjs")], askMode: "ask" };

/** The app as somebody has it who has worked with this project before. `size`: as large as the window was then, for `open` with `again`. */
export async function fresh(project, settings = {}, size) {
  await end();
  clear();
  mkdirSync(userFolder, { recursive: true });
  mkdirSync(data, { recursive: true });
  const all = {
    "extensions.autoCheckUpdates": false,
    "extensions.ignoreRecommendations": true,
    "twominal.appearance.mode": "dark",
    "twominal.motion.level": "full",
    "editor.smoothScrolling": false,
    "twominal.agents.autoUpdate": false,
    "twominal.agents.servers": { scripted: AGENT },
    // Vim mode is on by default (A3). The runs type text as somebody does who
    // turned it off; what is about Vim mode turns it on.
    "twominal.vim.enabled": false,
    ...settings,
  };
  writeFileSync(join(userFolder, "settings.json"), JSON.stringify(all, null, 2));
  writeFileSync(join(data, "state.json"), JSON.stringify({ firstRunCompleted: true, ...(size && { openedWindows: [{ workspaceId: storageId(project), target: { path: project, kind: "folder" }, bounds: { x: 0, y: 40, ...size } }] }) }));
  writeFileSync(join(data, "trust.json"), JSON.stringify({ folders: [project] }));
}

/** As `workspace_id` in src-tauri/src/platform/session.rs. */
export function storageId(path) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(path)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, "0");
}
