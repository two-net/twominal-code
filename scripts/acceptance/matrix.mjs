// Which requirement of SRS.md is tested where (SRS §7). For `npm run accept`
// and for src/acceptance.node.test.ts.
//
// A test says itself what it is for: `it("is kept (WB-16)")` or
// `describe("... (HAR-8)")` in TypeScript, and in Rust a comment right above
// `#[test]`. What a program checks in the app is in runs.json. A name there or
// in a title is a promise: the test fails if the requirement does not hold.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAst } from "rolldown/parseAst";

export const root = join(import.meta.dirname, "../..");
const read = (name) => readFileSync(join(root, name), "utf8");
const filesIn = (folder, kind) =>
  readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
    .map((name) => `${folder}/${name.replaceAll("\\", "/")}`)
    .filter((name) => kind.test(name))
    .sort();

const ID = /\b[A-Z]{2,4}-\d+\b/g;

// ---- What is required ----

/** The requirements in the order of the SRS, each with the heading that it is under. */
export function requirements(srs = read("SRS.md")) {
  const found = [];
  let heading = "";
  for (const line of srs.split("\n")) {
    heading = /^###? (.+)$/.exec(line)?.[1] ?? heading;
    const [, id, text, priority] = /^\| ([A-Z]+-\d+) \| (.+) \| ([MSC]) \|$/.exec(line) ?? [];
    if (id) found.push({ id, text, priority, heading });
  }
  return found;
}

// ---- What is tested ----

const TITLED = /^(describe|it|test)$/;
/** What decides on which system a test runs. Others wait for something that `npm run resources` makes. */
const BY_SYSTEM = /\bplatform\b|\bisWindows\b|\bisMac\b|\bos\(/;

/** `it`, `it.each(...)` or `describe.skipIf(...)`: the function, what was added to it, and the code of that. */
function declared(callee, source) {
  const added = [];
  let at = callee;
  for (;;) {
    if (at.type === "Identifier") return TITLED.test(at.name) ? added : undefined;
    if (at.type === "CallExpression") at = at.callee;
    else if (at.type === "MemberExpression" && at.property.type === "Identifier") {
      added.push({ name: at.property.name, code: source.slice(at.end, callee.end) });
      at = at.object;
    } else return undefined;
  }
}
const titleOf = (node) => (node?.type === "Literal" && typeof node.value === "string" ? node.value : node?.type === "TemplateLiteral" ? node.quasis.map(({ value }) => value.cooked).join("…") : undefined);

/** The tests in a file that name requirements. One that never runs is none. */
export function testsIn({ name, source }) {
  const found = [];
  const visit = (node, skipped) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((one) => visit(one, skipped));
    if (node.type === "CallExpression") {
      const added = declared(node.callee, source);
      const title = added && titleOf(node.arguments[0]);
      if (title !== undefined) {
        skipped ||= added.some((one) => one.name === "skip" || one.name === "todo");
        const ids = title.match(ID) ?? [];
        const some = added.some((one) => (one.name === "skipIf" || one.name === "runIf") && BY_SYSTEM.test(one.code));
        if (ids.length && !skipped) found.push({ file: name, title, ids, some });
      }
    }
    for (const [key, value] of Object.entries(node)) if (key !== "type" && value && typeof value === "object") visit(value, skipped);
  };
  visit(parseAst(source, { lang: name.endsWith("x") ? "tsx" : "ts" }).body, false);
  return found;
}

/** The same for Rust: `// WB-8: ...` between the test and what is before it. */
export function nativeTestsIn({ name, source }) {
  const lines = source.split("\n");
  // Some modules of tests are for Unix only, as they need its shell.
  const some = /^#\[cfg\(all\(test, (unix|windows|target_os = "\w+")\)\)\]$/m.test(source);
  return lines.flatMap((line, at) => {
    const [, test] = /^\s*(?:async )?fn (\w+)\(/.exec(line) ?? [];
    if (!test) return [];
    const before = [];
    for (let i = at - 1; i >= 0 && /^\s*(#\[|\/\/)/.test(lines[i]); i--) before.unshift(lines[i].trim());
    if (!before.includes("#[test]") || before.some((one) => one.startsWith("#[ignore"))) return [];
    const ids = before.filter((one) => one.startsWith("//")).join(" ").match(ID) ?? [];
    return ids.length ? [{ file: name, title: test.replaceAll("_", " "), ids, some: some || before.some((one) => one.startsWith("#[cfg(")) }] : [];
  });
}

/** Where each script has its scenarios: the constant whose keys they are. */
const SCENARIOS = { perf: "RUN", crash: "ALL", access: "CHECKS", features: "SCENARIOS", agents: "SCENARIOS" };

/** The names of the scenarios that a script has, or none if it has only one. */
export function scenariosOf(script) {
  if (!SCENARIOS[script]) return [];
  const source = read(`scripts/${script}/run.mjs`);
  const keys = [];
  const collect = (node) => {
    if (node.type === "ObjectExpression") for (const one of node.properties) one.type === "SpreadElement" ? collect(one.argument) : keys.push(one.key.name ?? one.key.value);
    if (node.type === "LogicalExpression") collect(node.right);
  };
  for (const node of parseAst(source, { lang: "js" }).body) {
    for (const { id, init } of node.type === "VariableDeclaration" ? node.declarations : []) if (id.name === SCENARIOS[script] && init) collect(init);
  }
  return keys;
}

/** What programs check in the app, from runs.json: which requirements, by script and scenario. */
export const runs = () => JSON.parse(read("scripts/acceptance/runs.json"));

/** Everything that tests something, with the ids of what it is for. */
export function tests() {
  const source = (name) => ({ name, source: read(name) });
  return [
    ...filesIn("src", /\.test\.tsx?$/).flatMap((name) => testsIn(source(name))),
    ...filesIn("src-tauri/src", /\.rs$/).flatMap((name) => nativeTestsIn(source(name))),
    ...Object.entries(runs()).flatMap(([script, scenarios]) => Object.entries(scenarios).map(([scenario, ids]) => ({ run: `npm run ${script}${scenario ? ` -- ${scenario}` : ""}`, file: `scripts/${script}/run.mjs`, title: scenario, ids, some: script === "crash" && scenario === "offline" }))),
  ];
}

/** Each requirement with its tests. */
export function matrix() {
  const all = tests();
  return requirements().map((one) => ({ ...one, tests: all.filter(({ ids }) => ids.includes(one.id)) }));
}

/** Ids that a test names and the SRS does not have. */
export function unknown() {
  const known = new Set(requirements().map(({ id }) => id));
  const kinds = new Set([...known].map((id) => id.split("-")[0]));
  return tests().flatMap(({ file, title, ids }) => ids.filter((id) => kinds.has(id.split("-")[0]) && !known.has(id)).map((id) => `${file}: ${title}: ${id}`));
}
