// Fetches the Node.js that runs extensions, for the computer that the app is
// built for. It is part of the app, so that extensions work without a
// Node.js of the user's, and always with the same one.
//
//   npm run resources
//
// Each download is checked against the checksum below, which comes from
// https://nodejs.org/dist/v<VERSION>/SHASUMS256.txt. Running this again does
// nothing unless this file or the target has changed.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "24.24.0";
const CHECKSUMS = {
  "darwin-arm64.tar.xz": "b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960",
  "darwin-x64.tar.xz": "9f749d88dc6e897408052afabe47634f9543b3f79a1e019324cbc8adba4c4862",
  "linux-arm64.tar.xz": "1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31",
  "linux-x64.tar.xz": "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17",
  "win-arm64.zip": "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f",
  "win-x64.zip": "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
};

// Tauri says what it builds for; otherwise it is this computer.
const { TAURI_ENV_PLATFORM: platform = process.platform, TAURI_ENV_ARCH: arch = process.arch } = process.env;
const windows = platform.startsWith("win");
const system = windows ? "win" : platform;
const cpu = { aarch64: "arm64", arm64: "arm64", x86_64: "x64", x64: "x64" }[arch];
const file = `${system}-${cpu}.${windows ? "zip" : "tar.xz"}`;
const checksum = CHECKSUMS[file];
if (!checksum) throw new Error(`There is no Node.js to take along for ${platform} ${arch}.`);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "src-tauri", "resources", "node");
const stamp = join(target, ".fetched");
if (existsSync(stamp) && readFileSync(stamp, "utf8") === checksum) process.exit(0);

const cache = join(root, "node_modules", ".cache", "twominal");
mkdirSync(cache, { recursive: true });
const name = `node-v${VERSION}-${file}`;
const archive = join(cache, name);
const good = () => existsSync(archive) && createHash("sha256").update(readFileSync(archive)).digest("hex") === checksum;
if (!good()) {
  const address = `https://nodejs.org/dist/v${VERSION}/${name}`;
  console.log(`Fetching ${address}...`);
  const answer = await fetch(address);
  if (!answer.ok) throw new Error(`${address}: ${answer.status} ${answer.statusText}`);
  writeFileSync(archive, Buffer.from(await answer.arrayBuffer()));
  if (!good()) {
    rmSync(archive);
    throw new Error(`${name} is not what its publisher released: its checksum is another.`);
  }
}

// Only the program and its licence. npm and the headers are for building extensions.
const folder = name.replace(/\.(zip|tar\.xz)$/, "");
const program = windows ? "node.exe" : "node";
const inside = windows ? program : `bin/${program}`;
const unpacked = mkdtempSync(join(cache, "node-"));
try {
  // Windows has one that knows zip files. The one of Git, which may be found before it, does not.
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", archive, "-C", unpacked, `${folder}/${inside}`, `${folder}/LICENSE`], { stdio: "inherit" });
  const next = `${target}.next`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  cpSync(join(unpacked, folder, ...inside.split("/")), join(next, program));
  chmodSync(join(next, program), 0o755);
  cpSync(join(unpacked, folder, "LICENSE"), join(next, "LICENSE"));
  writeFileSync(join(next, ".fetched"), checksum);
  rmSync(target, { recursive: true, force: true });
  renameSync(next, target);
} finally {
  rmSync(unpacked, { recursive: true, force: true });
}
console.log(`Node.js ${VERSION} for ${system}-${cpu}.`);
