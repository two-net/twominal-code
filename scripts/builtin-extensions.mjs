// Fetches the extensions that come with the app: VS Code's own, under the MIT
// licence, from its public repository. They are not kept in this one.
//
//   npm run resources
//
// The commit below names the content: git checks every file against it. The
// result goes to src-tauri/resources/extensions/, which is part of the app.
// Running it again does nothing unless this file has changed.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "rolldown";

const REPOSITORY = "https://github.com/microsoft/vscode";
/** Tag 1.150.0: the version whose API the app has (API_VERSION in src/extension-host/manifest/engine.ts). */
const COMMIT = "c1c08d4bc39acf595a956a93846b9cd257d466af";

/** Those without a program: languages, grammars, snippets and themes. */
const DECLARATIVE = [
  "bat", "clojure", "coffeescript", "cpp", "csharp", "css", "dart", "diff", "docker", "dotenv", "fsharp", "go", "groovy",
  "handlebars", "hlsl", "html", "ini", "java", "javascript", "json", "julia", "latex", "less", "log", "lua", "make", "markdown-basics",
  "objective-c", "perl", "php", "powershell", "prompt-basics", "pug", "python", "r", "razor", "restructuredtext", "ruby", "rust", "scss",
  "shaderlab", "shellscript", "sql", "swift", "typescript-basics", "vb", "xml", "yaml",
  "theme-abyss", "theme-defaults", "theme-kimbie-dark", "theme-modern-icons", "theme-monokai", "theme-monokai-dimmed", "theme-quietlight",
  "theme-red", "theme-seti", "theme-solarized-dark", "theme-solarized-light", "theme-tomorrow-night-blue",
];

/** Those with a program. It is put together from its source, as it is in VS Code. */
const PROGRAMS = [
  // The lists of references, of calls and of types. Other extensions fill it as well.
  { name: "references-view", entry: "src/extension.ts" },
];
const ALL = [...DECLARATIVE, ...PROGRAMS.map(({ name }) => name)];

/** What only building or testing them needs. */
const LEFT_OUT = new Set(["build", "test", "src", "node_modules", "demo.png", "cgmanifest.json", "package-lock.json", ".npmrc", ".gitignore"]);
const wanted = (path) => {
  const name = basename(path);
  return !LEFT_OUT.has(name) && !name.startsWith(".vscode") && !/^(tsconfig|esbuild).*/.test(name) && !/\.md$/i.test(name);
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "src-tauri", "resources", "extensions");
const stamp = join(target, ".fetched");
const version = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex");

if (existsSync(stamp) && readFileSync(stamp, "utf8") === version) process.exit(0);

const cache = join(root, "node_modules", ".cache", "twominal", `vscode-${COMMIT}`);
const git = (...args) => execFileSync("git", ["-C", cache, ...args], { stdio: ["ignore", "ignore", "inherit"] });
console.log(`Fetching the built-in extensions from ${REPOSITORY} (${COMMIT.slice(0, 10)})...`);
mkdirSync(cache, { recursive: true });
if (!existsSync(join(cache, ".git"))) {
  git("init", "--quiet");
  git("remote", "add", "origin", REPOSITORY);
}
git("sparse-checkout", "set", "--no-cone", "/LICENSE.txt", "/ThirdPartyNotices.txt", ...ALL.map((name) => `/extensions/${name}/`));
git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", COMMIT);
git("-c", "advice.detachedHead=false", "checkout", "--quiet", "--force", COMMIT);

// Put together beside the old ones, so that a failure leaves those alone.
const next = `${target}.next`;
rmSync(next, { recursive: true, force: true });
mkdirSync(next, { recursive: true });
for (const file of ["LICENSE.txt", "ThirdPartyNotices.txt"]) cpSync(join(cache, file), join(next, file));
for (const name of DECLARATIVE) {
  const from = join(cache, "extensions", name);
  const { main, browser } = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
  if (main || browser) throw new Error(`${name} has a program, so it has to be built.`);
  cpSync(from, join(next, name), { recursive: true, filter: wanted });
}
for (const { name, entry } of PROGRAMS) {
  const from = join(cache, "extensions", name);
  const { main } = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
  cpSync(from, join(next, name), { recursive: true, filter: wanted });
  await build({
    input: join(from, entry),
    cwd: from,
    platform: "node",
    external: ["vscode"],
    // Theirs is made for their own way of building.
    tsconfig: false,
    output: { file: join(next, name, `${main.replace(/\.js$/, "")}.js`), format: "cjs", minify: true },
    logLevel: "warn",
  });
}
writeFileSync(join(next, ".fetched"), version);
rmSync(target, { recursive: true, force: true });
renameSync(next, target);

const size = (path) => (statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0) : statSync(path).size);
console.log(`${ALL.length} extensions, ${(size(target) / 1e6).toFixed(1)} MB.`);
