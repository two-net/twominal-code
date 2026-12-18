// Writes latest.json for a release (SRS UPD-1): for each system, the file
// that the app updates itself from, and its signature. The app reads it in
// src-tauri/src/platform/update.rs, from the newest release.
//
//   node scripts/latest.mjs <folder> <tag> [--key <public key>]
//
// The folder has the files as they are published, each with the `.sig` that
// `tauri signer sign` wrote beside it. .github/workflows/release.yml runs this.
// Each signature is checked as the app checks it, with the key the app has
// (RELEASE_KEY in update.rs), so that a secret that does not fit it stops the
// release instead of every update. `--key` is for trying this out.

import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [folder, tag, option, given] = process.argv.slice(2);
if (!folder || !/^v\d+\.\d+\.\d+/.test(tag ?? "") || (option && option !== "--key")) throw new Error("Usage: node scripts/latest.mjs <folder> <tag, as v1.0.0> [--key <public key>]");
const version = tag.slice(1);
const repository = process.env.GITHUB_REPOSITORY ?? "two-net/twominal-code";

// The names that Tauri's updater gives the systems, and which file is for each.
// A `.deb` or an `.rpm` is updated by the system's own tools.
const SYSTEMS = {
  "darwin-aarch64": `_${version}_aarch64.dmg`,
  "windows-x86_64": `_${version}_x64-setup.exe`,
  "linux-x86_64": `_${version}_amd64.AppImage`,
};

/** minisign's public key: "Ed", its id, and the Ed25519 key. */
const keyText = given ?? /const RELEASE_KEY: &str = "([^"]+)";/.exec(readFileSync(new URL("../src-tauri/src/platform/update.rs", import.meta.url), "utf8"))?.[1];
if (!keyText) throw new Error("update.rs has no RELEASE_KEY.");
const keyBytes = Buffer.from(keyText, "base64");
const keyId = keyBytes.subarray(2, 10);
const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), keyBytes.subarray(10, 42)]), format: "der", type: "spki" });

/** As minisign-verify does in update.rs: of the file's BLAKE2b hash, with the trusted comment naming the file. */
function check(file, name, signature) {
  const [, line = "", trusted = "", global = ""] = Buffer.from(signature, "base64").toString("utf8").split("\n");
  const bytes = Buffer.from(line, "base64");
  const signed = bytes.subarray(10, 74);
  const comment = trusted.replace(/^trusted comment: /, "");
  const fits =
    bytes.subarray(0, 2).toString() === "ED" &&
    bytes.subarray(2, 10).equals(keyId) &&
    verify(null, createHash("blake2b512").update(readFileSync(file)).digest(), key, signed) &&
    verify(null, Buffer.concat([signed, Buffer.from(comment)]), key, Buffer.from(global, "base64")) &&
    comment.split("\t").includes(`file:${name}`);
  if (!fits) throw new Error(`The signature of ${name} does not fit the release key in update.rs. Is TAURI_SIGNING_PRIVATE_KEY its other half?`);
}

const files = readdirSync(folder);
const platforms = Object.fromEntries(
  Object.entries(SYSTEMS).map(([system, end]) => {
    const name = files.find((file) => file.endsWith(end));
    if (!name) throw new Error(`There is no file of version ${version} for ${system}.`);
    const signature = readFileSync(join(folder, `${name}.sig`), "utf8").trim();
    check(join(folder, name), name, signature);
    return [system, { url: `https://github.com/${repository}/releases/download/${tag}/${name}`, signature }];
  }),
);
const notes = `https://github.com/${repository}/releases/tag/${tag}`;
writeFileSync(join(folder, "latest.json"), `${JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2)}\n`);
console.log(`latest.json names ${Object.keys(platforms).join(", ")}.`);
