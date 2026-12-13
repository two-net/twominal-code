// Extensions from Open VSX, in the versions that `extensions.json` names.
// They are kept in node_modules/.cache, for this run and the performance run.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REGISTRY = "https://open-vsx.org";
export const NOT_TRIED = ", so it was not tried.";
export const cache = join(dirname(fileURLToPath(import.meta.url)), "../../node_modules/.cache/twominal/compat");
mkdirSync(cache, { recursive: true });

export const key = (id) => id.toLowerCase();
export const pathOf = (id) => id.split(".").map(encodeURIComponent).join("/");

async function get(address) {
  for (let attempt = 1; ; attempt++) {
    const answer = await fetch(address);
    if (answer.ok) return answer;
    if (attempt === 4 || (answer.status !== 429 && answer.status < 500)) throw Object.assign(new Error(`${address}: ${answer.status} ${answer.statusText}`), { status: answer.status });
    await new Promise((done) => setTimeout(done, attempt * 5000));
  }
}
export const json = async (path) => (await get(`${REGISTRY}${path}`)).json();

/** The containers have this computer's processor. */
const arch = process.arch === "x64" ? "x64" : "arm64";

/** The VSIX file of an extension, with the ids of those it needs. */
export async function fetchVsix(id, version) {
  // Some have builds for single platforms, and some have one for all.
  let info;
  for (const platform of [`linux-${arch}`, "universal"]) {
    info ??= await json(`/api/${pathOf(id)}/${platform}/${version}`).catch((error) => (error.status === 404 ? undefined : Promise.reject(error)));
  }
  if (!info) throw new Error(`There is no build of ${id} ${version} for Linux on ${arch}${NOT_TRIED}`);
  const file = join(cache, `${key(id)}-${version}-${info.targetPlatform}.vsix`);
  const ids = (list) => (list ?? []).map((one) => `${one.namespace}.${one.extension}`);
  const others = { needs: ids(info.dependencies), pack: ids(info.bundledExtensions) };
  if (existsSync(file)) return { file, ...others };
  const bytes = Buffer.from(await (await get(info.files.download)).arrayBuffer());
  if (info.files.sha256) {
    const wanted = (await (await get(info.files.sha256)).text()).trim().split(/\s/)[0];
    const is = createHash("sha256").update(bytes).digest("hex");
    if (is !== wanted) throw new Error(`The download of ${id} is not what its publisher released: its checksum is another.`);
  }
  writeFileSync(`${file}.part`, bytes);
  renameSync(`${file}.part`, file);
  return { file, ...others };
}
