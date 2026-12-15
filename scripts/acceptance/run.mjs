// The acceptance of version 1.0 (SRS §7): what holds, what is open, and which
// test is for which requirement.
//
//   npm run accept                       what is open
//   npm run accept -- WB-5 HAR-8         the tests of these requirements, by name
//   npm run accept -- --docs             writes docs/acceptance.md
//   npm run accept -- --release v1.0.0   whether this may be released under that tag
//
// `--release` is for .github/workflows/release.yml. From 1.0.0 on nothing may
// be open. Before that it only says what is. `--notes <file>` writes that down.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { matrix, requirements, root } from "./matrix.mjs";
import { openOf, status, version, writePage } from "./status.mjs";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 1).length > 0 : false);
const valued = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : undefined);
const docs = option("--docs");
const notes = valued("--notes");
const release = args.includes("--release");
const tag = valued("--release");

const problems = [];
if (release && !tag) problems.push("--release needs the tag, as v1.0.0.");
else if (release) {
  const wanted = tag.replace(/^v/, "");
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) problems.push(`${tag} is no tag for a release: it has to look like v1.0.0.`);
  const cargo = /^version = "(.+)"$/m.exec(readFileSync(join(root, "src-tauri/Cargo.toml"), "utf8"))?.[1];
  for (const [name, has] of Object.entries({ "package.json": version(), "src-tauri/Cargo.toml": cargo })) if (has !== wanted) problems.push(`${name} says ${has}, and the tag ${wanted}.`);
}

const known = new Set(requirements().map(({ id }) => id));
const strange = args.filter((arg) => !known.has(arg));
if (strange.length) throw new Error(`There is no ${strange.join(", ")}.`);

if (docs) {
  writePage();
  console.log("docs/acceptance.md is written.");
} else if (args.length) {
  for (const { id, text, priority, tests } of matrix().filter(({ id }) => args.includes(id))) {
    console.log(`${id} (${priority}) ${text}`);
    for (const { run, file, title, some } of tests) console.log(`  ${run ?? `${file}: ${title}`}${some ? " (not on every system)" : ""}`);
    if (!tests.length) console.log("  It has no test.");
  }
} else {
  const open = openOf(status());
  const said = open.length ? `Open in version ${version()}:\n\n${open.map((line) => `- ${line}`).join("\n")}` : `Version ${version()} meets every criterion of SRS §7.`;
  console.log(said);
  if (notes) writeFileSync(notes, `${said}\n`);
  if (release && open.length && Number(version().split(".")[0]) >= 1) problems.push(`Version ${version()} cannot be released while something is open.`);
}
for (const problem of problems) console.error(problem);
process.exitCode = problems.length ? 1 : 0;
