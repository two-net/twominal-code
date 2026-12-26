// Fetches the extensions that come with the app: VS Code's own, under the MIT
// licence, from its public repository, and grammars of other projects for
// languages that VS Code has nothing for. They are not kept in this one.
//
//   npm run resources
//
// The commits below name the content: git checks every file against them. What
// their programs need from npm is what VS Code's lock file names at that
// commit, with its checksums; none of it runs while it is installed. The
// result goes to src-tauri/resources/extensions/, which is part of the app.
// Running this again does nothing unless one of these files has changed.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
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

/** The program in the extension, and the one that it starts to learn about the language. */
const languageServer = (language) => ({
  name: `${language}-language-features`,
  parts: {
    [`client/dist/node/${language}ClientMain.js`]: `client/src/node/${language}ClientMain.ts`,
    [`server/dist/node/${language}ServerMain.js`]: `server/src/node/${language}ServerNodeMain.ts`,
  },
});

/** Markdown without the editor for formatted text: see stand-ins/markdownEditor.mjs. */
function withoutFormattedEditor({ contributes, ...manifest }) {
  const { linkPresentationProviders, commands, menus, keybindings, configuration, customEditors, ...rest } = contributes;
  const ofEditor = "activeCustomEditorId == 'vscode.markdown.editor'";
  const gone = new Set(commands.filter(({ enablement }) => enablement === ofEditor).map(({ command }) => command));
  const stays = ({ command }) => !gone.has(command);
  const settings = new Set(["markdown.experimental.richLinks.enabled", ...["highlightActiveBlock", "zoom", "initialMode", "renderWhitespace", "quickSuggestions"].map((name) => `markdown.editor.${name}`)]);
  return {
    ...manifest,
    contributes: {
      ...rest,
      commands: commands.filter(stays),
      menus: Object.fromEntries(Object.entries(menus).map(([menu, items]) => [menu, items.filter(stays)])),
      keybindings: keybindings.filter(stays),
      configuration: configuration.map((part) => ({ ...part, properties: Object.fromEntries(Object.entries(part.properties).filter(([key]) => !settings.has(key))) })),
      customEditors: customEditors.filter(({ viewType }) => viewType !== "vscode.markdown.editor"),
    },
  };
}

const GIT_MODULES = ["actionButton", "artifactProvider", "autofetch", "blame", "decorationProvider", "diagnostics", "editSessionIdentityProvider", "fileSystemProvider", "statusbar", "terminal", "timelineProvider"];
/** What the app's own view does, so that both know the same repositories, and what nobody needs to be told twice. */
const GIT_DEFAULTS = {
  "git.openRepositoryInParentFolders": "always",
  "git.showProgress": false,
  "git.ignoreLegacyWarning": true,
  "git.ignoreMissingGitWarning": true,
  "git.ignoreWindowsGit27Warning": true,
  "git.ignoreLimitWarning": true,
};

/** Git for other extensions only: it starts when there are some, and the app's own view is the one to see. */
function withoutInterface({ contributes, ...manifest }) {
  const { configuration, configurationDefaults } = contributes;
  return {
    ...manifest,
    activationEvents: ["onOtherPrograms"],
    contributes: {
      configurationDefaults,
      configuration: [configuration].flat().map((part) => ({
        ...part,
        // Commands that others run go by these. `included: false` keeps them out of the Settings editor.
        properties: Object.fromEntries(Object.entries(part.properties).map(([key, setting]) => [key, { ...setting, included: false, ...(key in GIT_DEFAULTS && { default: GIT_DEFAULTS[key] }) }])),
      })),
    },
  };
}

/**
 * Signing in to GitHub, without the app that Microsoft has registered there for
 * VS Code: this is another one. Until there is one for Twominal Code, whose id
 * belongs here, users sign in with a personal access token.
 */
const GITHUB_CLIENT_ID = "";
const GITHUB_EDITS = {
  "src/config.ts": [/gitHubClientId: '\w+'/, `gitHubClientId: '${GITHUB_CLIENT_ID}'`],
  // A code to type in on the web page needs a registered app as well.
  "src/flows.ts": [/new DeviceCodeFlow\(\),/, "...(Config.gitHubClientId ? [new DeviceCodeFlow()] : []),"],
};

/** The arrows from conflict to conflict are for a file. They go by the last one that had buttons, and a comparison has none. */
function withoutComparisons({ contributes, ...manifest }) {
  const title = contributes.menus["editor/title"].map((item) => ({ ...item, when: `${item.when} && !isInDiffEditor` }));
  return { ...manifest, contributes: { ...contributes, menus: { ...contributes.menus, "editor/title": title } } };
}

/** Copying an output and opening it as a text is the app's own. */
function withoutOutputCommands({ contributes, enabledApiProposals, ...manifest }) {
  const stays = ({ command }) => !command.startsWith("notebook.cellOutput.");
  return { ...manifest, contributes: { ...contributes, commands: contributes.commands.filter(stays), menus: Object.fromEntries(Object.entries(contributes.menus).map(([menu, items]) => [menu, items.filter(stays)])) } };
}

/**
 * Those with a program:
 *   parts     what is put together from which source; the first is the one that the app starts, if there are any
 *   pages     the same for what runs in a page of the extension
 *   files     what is taken as it is, from the extension or from a package: that, and the path in it
 *   standIns  modules of the extension itself that are replaced
 *   edits     what is different in a module: what is replaced there, and by what
 *   change    what is different in the manifest
 */
const PROGRAMS = [
  // The lists of references, of calls and of types. Other extensions fill it as well.
  { name: "references-view", parts: { "dist/extension.js": "src/extension.ts" } },
  languageServer("json"),
  languageServer("css"),
  languageServer("html"),
  { name: "typescript-language-features", parts: { "dist/extension.js": "src/extension.ts" } },
  { name: "emmet", parts: { "dist/node/emmetNodeMain.js": "src/node/emmetNodeMain.ts" } },
  {
    name: "markdown-language-features",
    parts: { "dist/extension.js": "src/extension.ts" },
    pages: { "media/index.js": "preview-src/index.ts", "media/pre.js": "preview-src/pre.ts", "notebook-out/index.js": "notebook/index.ts" },
    files: { "dist/serverWorkerMain.js": ["vscode-markdown-languageserver", "dist/node/workerMain.js"] },
    standIns: Object.fromEntries(["markdownEditorProvider", "markdownEditorProtocol", "linkPresentation/linkPresentationService"].map((name) => [`src/preview/${name}.ts`, "markdownEditor.mjs"])),
    change: withoutFormattedEditor,
  },
  {
    name: "markdown-math",
    parts: { "dist/extension.js": "src/extension.ts" },
    pages: { "notebook-out/katex.js": "notebook/katex.ts" },
    files: { "notebook-out/katex.min.css": ["@vscode/markdown-it-katex/katex", "dist/katex.min.css"], "notebook-out/fonts": ["@vscode/markdown-it-katex/katex", "dist/fonts"] },
  },
  { name: "git-base", parts: { "dist/extension.js": "src/extension.ts" }, change: (manifest) => ({ ...manifest, activationEvents: [] }) },
  {
    name: "git",
    parts: { "dist/main.js": "src/main.ts", "dist/askpass-main.js": "src/askpass-main.ts", "dist/git-editor-main.js": "src/git-editor-main.ts" },
    // Git runs these when it wants to ask something.
    files: Object.fromEntries(["askpass", "askpass-empty", "ssh-askpass", "ssh-askpass-empty", "git-editor", "git-editor-empty"].map((name) => [`dist/${name}.sh`, `src/${name}.sh`])),
    standIns: Object.fromEntries(GIT_MODULES.map((name) => [`src/${name}.ts`, "git.mjs"])),
    change: withoutInterface,
  },
  { name: "github-authentication", parts: { "dist/extension.js": "src/extension.ts" }, edits: GITHUB_EDITS },
  // The colours of a conflict in a file, and the buttons above it that settle it.
  { name: "merge-conflict", parts: { "dist/mergeConflictMain.js": "src/mergeConflictMain.ts" }, change: withoutComparisons },
  // Files of Jupyter, and what draws the outputs of all notebooks.
  {
    name: "ipynb",
    parts: { "dist/ipynbMain.node.js": "src/ipynbMain.node.ts", "dist/notebookSerializerWorker.js": "src/notebookSerializerWorker.ts" },
    pages: { "notebook-out/cellAttachmentRenderer.js": "notebook-src/cellAttachmentRenderer.ts" },
    change: withoutOutputCommands,
  },
  { name: "notebook-renderers", pages: { "renderer-out/index.js": "src/index.ts" } },
];
const ALL = [...DECLARATIVE, ...PROGRAMS.map(({ name }) => name)];

/** TOML 1.1, where the grammar is for 1.0: the escapes \e and \x41, and times without seconds. */
const TOML_EDITS = [
  [/\(\[btnfr/g, "(x[0-9A-Fa-f]{2}|[btnfre"],
  [/\[\^btnfr/g, "[^btnfre"],
  [/:\\\\d\{2\}\(\?:\\\\\.\\\\d\+\)\?/g, String.raw`(?::\\d{2}(?:\\.\\d+)?)?`],
];

/**
 * Languages that VS Code has no extension for: grammars of other projects,
 * each with a manifest of the app's own. All are declarative.
 *   files          what is taken, from `folder` in the repository
 *   edits          what is different in a file: everything that is replaced there, and by what
 *   configuration  how the language is typed
 *   manifest       the publisher is that of all extensions that come with the app: see isBuiltin in src/extension-host/client/catalog.ts
 */
const OTHERS = [
  {
    // From Even Better TOML, without its language server.
    repository: "https://github.com/tamasfe/taplo",
    commit: "08f343be02ce1b20296470396a42f0fa47820449",
    folder: "editors/vscode",
    files: ["LICENSE.md", "toml.tmLanguage.json", "toml.markdown.tmLanguage.json", "toml.frontmatter.tmLanguage.json"],
    edits: { "toml.tmLanguage.json": TOML_EDITS },
    configuration: {
      comments: { lineComment: "#" },
      brackets: [["[", "]"], ["{", "}"]],
      autoClosingPairs: [
        { open: "[", close: "]" },
        { open: "{", close: "}" },
        { open: '"', close: '"', notIn: ["string"] },
        { open: "'", close: "'", notIn: ["string", "comment"] },
      ],
      surroundingPairs: [["[", "]"], ["{", "}"], ['"', '"'], ["'", "'"]],
    },
    manifest: {
      name: "toml",
      displayName: "TOML Language Basics",
      description: "Provides syntax highlighting and bracket matching in TOML files.",
      version: "1.0.0",
      publisher: "vscode",
      license: "MIT",
      engines: { vscode: "*" },
      categories: ["Programming Languages"],
      contributes: {
        languages: [
          {
            id: "toml",
            aliases: ["TOML", "toml"],
            extensions: [".toml"],
            filenames: ["Cargo.lock", "Gopkg.lock", "Pipfile", "pdm.lock", "poetry.lock", "uv.lock"],
            configuration: "./language-configuration.json",
          },
        ],
        grammars: [
          { language: "toml", scopeName: "source.toml", path: "./toml.tmLanguage.json" },
          { scopeName: "markdown.toml.frontmatter.codeblock", path: "./toml.frontmatter.tmLanguage.json", injectTo: ["text.html.markdown"] },
          { scopeName: "markdown.toml.codeblock", path: "./toml.markdown.tmLanguage.json", injectTo: ["text.html.markdown"], embeddedLanguages: { "meta.embedded.block.toml": "toml" } },
        ],
      },
      repository: { type: "git", url: "https://github.com/tamasfe/taplo.git" },
    },
  },
];

/** What only building or testing them needs. */
const LEFT_OUT = new Set(["build", "scripts", "types", "test", "test-workspace", "src", "preview-src", "markdown-editor-src", "notebook", "notebook-src", "node_modules", "demo.png", "cgmanifest.json", "package-lock.json", ".npmrc", ".npmignore", ".gitignore"]);
const wanted = (path) => {
  const name = basename(path);
  return !LEFT_OUT.has(name) && !name.startsWith(".vscode") && !/^(tsconfig|esbuild).*/.test(name) && !/\.md$/i.test(name);
};
/** TypeScript without its own command, its typings and its translations. */
const wantedOfTypeScript = (path) => !/^(bin|node_modules|_?tsc\.js|typescript\.d\.ts|tsserverlibrary.*|[a-z]{2}(-[a-z]+)?|README\.md|SECURITY\.md)$/.test(basename(path));

const scripts = dirname(fileURLToPath(import.meta.url));
const root = join(scripts, "..");
const standIn = (file) => join(scripts, "stand-ins", file);
/** Packages that are not taken along, and what stands in for them. */
const STAND_INS = { "@vscode/extension-telemetry": standIn("telemetry.mjs"), "vscode-tas-client": standIn("experiments.mjs"), "@vscode/fs-copyfile": standIn("copyFiles.mjs"), "lodash.throttle": standIn("throttle.cjs") };

const target = join(root, "src-tauri", "resources", "extensions");
const stamp = join(target, ".fetched");
const version = [fileURLToPath(import.meta.url), ...readdirSync(join(scripts, "stand-ins")).sort().map((file) => join(scripts, "stand-ins", file))].reduce((hash, file) => hash.update(readFileSync(file)), createHash("sha256")).digest("hex");

if (existsSync(stamp) && readFileSync(stamp, "utf8") === version) process.exit(0);

const caches = join(root, "node_modules", ".cache", "twominal");
const cache = join(caches, `vscode-${COMMIT}`);
const source = join(cache, "extensions");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
/** The folder of a package that something in `from` uses, or one that that package uses: "a/b", or "@a/b/c". */
function packageFolder(from, path) {
  const [, name, inner] = /^((?:@[^/]+\/)?[^/]+)(?:\/(.+))?$/.exec(path);
  for (let folder = from; folder.startsWith(cache); folder = dirname(folder)) {
    const found = join(folder, "node_modules", name);
    if (existsSync(found)) return inner ? packageFolder(realpathSync(found), inner) : realpathSync(found);
  }
  throw new Error(`${from} has no package ${name}.`);
}

/** Puts these paths of a repository into a folder, as they are at a commit. */
function checkout(folder, repository, commit, paths) {
  // Git for Windows would change the line ends, and refuse the longest paths.
  const same = ["core.autocrlf=false", "core.eol=lf", "core.longpaths=true"].flatMap((setting) => ["-c", setting]);
  const git = (...args) => execFileSync("git", ["-C", folder, ...same, ...args], { stdio: ["ignore", "ignore", "inherit"] });
  mkdirSync(folder, { recursive: true });
  if (!existsSync(join(folder, ".git"))) {
    git("init", "--quiet");
    git("remote", "add", "origin", repository);
  }
  git("sparse-checkout", "set", "--no-cone", ...paths.map((path) => `/${path}`));
  git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", commit);
  git("-c", "advice.detachedHead=false", "checkout", "--quiet", "--force", commit);
}

function fetchSources() {
  const files = ["LICENSE.txt", "ThirdPartyNotices.txt", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "build/npm/patches/", "extensions/package.json"];
  checkout(cache, REPOSITORY, COMMIT, [...files, ...ALL.map((name) => `extensions/${name}/`)]);
}

/** What the programs are built from, as VS Code has it: its lock file is pnpm's. */
function installPackages() {
  // VS Code itself is a package there too, and needs very much.
  const lock = join(cache, "pnpm-lock.yaml");
  const text = readFileSync(lock, "utf8");
  const from = text.indexOf("\n  .:\n", text.lastIndexOf("\nimporters:\n"));
  const to = text.indexOf("\n  extensions:\n", from);
  if (from < 0 || to < 0) throw new Error("VS Code's lock file is not as it was.");
  writeFileSync(lock, text.slice(0, from) + text.slice(to));
  writeFileSync(join(cache, "package.json"), '{ "private": true }\n');
  // All that pnpm keeps is kept here, not in the home folder.
  const own = join(cache, ".pnpm");
  const places = Object.fromEntries(["CACHE", "CONFIG", "DATA", "STATE"].map((name) => [`XDG_${name}_HOME`, own]));
  const projects = PROGRAMS.flatMap(({ name }) => [name, `${name}/server`]).filter((path) => existsSync(join(source, path, "package.json")));
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules", "pnpm", "bin", "pnpm.mjs"),
      ...["install", "--frozen-lockfile", "--prod", "--ignore-scripts", "--ignore-pnpmfile", "--reporter", "silent", "--store-dir", join(own, "store")],
      // The lock file says which versions, and asking for news about them takes long.
      ...["--config.minimum-release-age=0", "--config.update-notifier=false"],
      ...["./extensions", ...projects.map((path) => `./extensions/${path}`)].flatMap((path) => ["--filter", path]),
    ],
    { cwd: cache, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, ...places } },
  );
}

/** The manifest as the app takes it. */
function settle(manifest, { parts = {}, change = (same) => same }) {
  const { browser, main, aiKey, scripts: _scripts, dependencies, devDependencies, overrides, ...rest } = manifest;
  const [first] = Object.keys(parts);
  return change({ ...rest, ...(first && { main: `./${first}` }) });
}

/** Packages that are in one of the programs, by name and version. */
const taken = new Map();
function take(modules) {
  for (const id of modules) {
    if (!id.startsWith(cache)) continue;
    const [, name] = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(id.slice(cache.length).replaceAll("\\", "/")) ?? [];
    if (!name) continue;
    const folder = id.slice(0, id.replaceAll("\\", "/").lastIndexOf(`/node_modules/${name}/`) + 14 + name.length);
    takePackage(name, folder);
  }
}
const takePackage = (name, folder) => taken.set(`${name}@${readJson(join(folder, "package.json")).version}`, folder);
/** Their licences, for the notices of the app. */
function notices() {
  const of = ([name, folder]) => {
    const { license } = readJson(join(folder, "package.json"));
    const file = readdirSync(folder).find((entry) => /^(licen[cs]e|copying)/i.test(entry) && statSync(join(folder, entry)).isFile());
    return `${name} (${typeof license === "string" ? license : "see below"})\n\n${file ? readFileSync(join(folder, file), "utf8").trim() : "The package has no text of its licence."}\n`;
  };
  const line = `\n${"-".repeat(80)}\n\n`;
  return `The programs of the extensions that come with Twominal Code contain these packages.\n${line}${[...taken].sort(([a], [b]) => (a < b ? -1 : 1)).map(of).join(line)}`;
}

async function bundle(to, { name, parts = {}, pages = {}, files = {}, standIns = {}, edits = {} }) {
  const from = join(source, name);
  const replaced = new Map(Object.entries(standIns).map(([module, by]) => [join(from, module), standIn(by)]));
  const changed = new Map(Object.entries(edits).map(([module, edit]) => [join(from, module), edit]));
  const unused = new Set([...replaced.keys(), ...changed.keys()]);
  const replace = {
    name: "stand-ins",
    async resolveId(id, importer, options) {
      if (!replaced.size || !id.startsWith(".")) return undefined;
      const found = await this.resolve(id, importer, { ...options, skipSelf: true });
      const by = found && replaced.get(normalize(found.id));
      if (by) unused.delete(normalize(found.id));
      return by;
    },
    transform(code, id) {
      if (!changed.has(normalize(id))) return undefined;
      const [what, by] = changed.get(normalize(id));
      unused.delete(normalize(id));
      if (!what.test(code)) throw new Error(`${id} has nothing like ${what}.`);
      return { code: code.replace(what, by) };
    },
  };
  const make = async (file, entry, options, output) => {
    const made = await build({
      input: join(from, entry),
      cwd: from,
      plugins: [replace],
      // Theirs is made for their own way of building.
      tsconfig: false,
      transform: { decorator: { legacy: true } },
      logLevel: "warn",
      ...options,
      output: { file: join(to, file), minify: true, codeSplitting: false, ...output },
    });
    take(made.output.flatMap((chunk) => chunk.moduleIds ?? []));
  };
  for (const [file, entry] of Object.entries(parts)) {
    // Programs of their own can be modules of the newer kind.
    const { type } = readJson(join(from, file.startsWith("server/") ? "server/package.json" : "package.json"));
    // Two are only tried for, and do without.
    const external = ["vscode", "typescript", "vscode-markdown-languageserver", "supports-color", "electron"];
    await make(file, entry, { platform: "node", external, resolve: { alias: STAND_INS, mainFields: ["module", "main"] } }, { format: type === "module" ? "esm" : "cjs" });
  }
  for (const [file, entry] of Object.entries(pages)) {
    // The fonts and styles are those of one KaTeX, so the program has to be as well.
    const alias = { ...STAND_INS, ...(name === "markdown-math" && { katex: packageFolder(from, "@vscode/markdown-it-katex/katex") }) };
    await make(file, entry, { platform: "browser", resolve: { alias, mainFields: ["browser", "module", "main"] } }, { format: "esm" });
  }
  if (unused.size) throw new Error(`Nothing in ${name} uses ${[...unused].join(", ")}.`);
  for (const [file, what] of Object.entries(files)) {
    if (typeof what === "string") {
      cpSync(join(from, what), join(to, file));
      continue;
    }
    const [path, inside] = what;
    const folder = packageFolder(from, path);
    cpSync(join(folder, inside), join(to, file), { recursive: true, dereference: true, filter: (one) => !/\.(ttf|woff)$/.test(one) });
    takePackage(readJson(join(folder, "package.json")).name, folder);
  }
}

/** Puts one of OTHERS together. */
function putTogether(to, { repository, commit, folder, files, edits, configuration, manifest }) {
  const from = join(caches, `${basename(repository)}-${commit}`);
  checkout(from, repository, commit, files.map((file) => `${folder}/${file}`));
  mkdirSync(to);
  for (const file of files) {
    let text = readFileSync(join(from, folder, file), "utf8");
    for (const [what, by] of edits[file] ?? []) {
      if (text.search(what) < 0) throw new Error(`${file} of ${repository} has nothing like ${what}.`);
      text = text.replace(what, by);
    }
    writeFileSync(join(to, file), text);
  }
  writeFileSync(join(to, "language-configuration.json"), JSON.stringify(configuration, null, 2));
  writeFileSync(join(to, "package.json"), JSON.stringify(manifest, null, 2));
}

console.log(`Fetching the built-in extensions from ${REPOSITORY} (${COMMIT.slice(0, 10)})...`);
fetchSources();
installPackages();

// Put together beside the old ones, so that a failure leaves those alone.
const next = `${target}.next`;
rmSync(next, { recursive: true, force: true });
mkdirSync(next, { recursive: true });
for (const file of ["LICENSE.txt", "ThirdPartyNotices.txt"]) cpSync(join(cache, file), join(next, file));
for (const name of DECLARATIVE) {
  const { main, browser } = readJson(join(source, name, "package.json"));
  if (main || browser) throw new Error(`${name} has a program, so it has to be built.`);
  cpSync(join(source, name), join(next, name), { recursive: true, filter: wanted });
}
for (const program of PROGRAMS) {
  const from = join(source, program.name);
  const to = join(next, program.name);
  cpSync(from, to, { recursive: true, filter: wanted });
  writeFileSync(join(to, "package.json"), JSON.stringify(settle(readJson(join(from, "package.json")), program), null, 2));
  await bundle(to, program);
}
for (const other of OTHERS) putTogether(join(next, other.manifest.name), other);
// Several of them use TypeScript, and look for it there.
const typescript = join(source, "node_modules", "typescript");
cpSync(typescript, join(next, "node_modules", "typescript"), { recursive: true, dereference: true, filter: wantedOfTypeScript });
writeFileSync(join(next, "ThirdPartyNotices-programs.txt"), notices());
writeFileSync(join(next, ".fetched"), version);
rmSync(target, { recursive: true, force: true });
renameSync(next, target);

const size = (path) => (statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0) : statSync(path).size);
console.log(`${ALL.length + OTHERS.length} extensions, ${(size(target) / 1e6).toFixed(1)} MB.`);
