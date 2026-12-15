// The run with agents (SRS §7, points 3 and 4): starts the app, and has it
// install each of the four agents, sign in, ask for one small change, allow
// it, review it and accept it. Then two of them talk from lane to lane.
//
//   npm run agents                       the four agents, then two lanes
//   npm run agents -- claude grok        only these, and two lanes of them
//   npm run agents -- scripted           the same with agents that are no model
//   npm run agents -- --no-build         with the app that was built last
//   npm run agents -- --docs             keeps the result for docs/acceptance.md; with names, those of the others stay
//
// The four need your accounts: you sign in to each when this asks for it, in
// the app's window or in the browser that the agent opens. Each does one tiny
// change in a folder made for this, and two of them one message; that counts
// against what you may use. The app allows just that, and refuses the rest
// (src/perf/agents.ts).
//
// It is the same build as for `npm run perf`, with folders of its own. Each
// agent gets an empty folder for its own settings, so that your own sign-in
// and settings are left alone and the sign-in can be seen. All of that is
// deleted at the end. Nothing is kept but names, versions and steps. If
// something failed, the app's log stays on this computer, to find out why.
//
// Antigravity finds your sign-in without that folder. If you are signed in
// there, its sign-in cannot be seen, and the result says so.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { keep, PROFILES, results, STEPS, tried, writePage } from "../acceptance/status.mjs";
import { AGENT, build, cache, clear, data, end, fresh, keepTraces, logs, open, ours, picture, sleep, spelled } from "../perf/app.mjs";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 1).length > 0 : false);
const [noBuild, docs] = ["--no-build", "--docs"].map(option);
const homes = join(cache, "agent-homes");
const result = join(cache, "agents.json");

const home = (id) => join(homes, id);
const none = (...names) => Object.fromEntries(names.map((name) => [name, ""]));
/**
 * How each agent of the registry is kept apart from the user's own: a folder
 * for its settings, and no keys from the user's shell. Each was tried.
 */
const APART = {
  "claude-acp": { env: { CLAUDE_CONFIG_DIR: home("claude-acp"), ...none("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN") } },
  "codex-acp": { env: { CODEX_HOME: home("codex-acp"), ...none("OPENAI_API_KEY", "CODEX_API_KEY") } },
  "antigravity-acp": { args: ["--gemini-dir", home("antigravity-acp")], env: none("GEMINI_API_KEY", "GOOGLE_API_KEY") },
  "grok-build": { env: { GROK_HOME: home("grok-build"), ...none("XAI_API_KEY") } },
};

const change = { file: "greeting.txt", before: "Hello world\n", after: "Hello moon\n" };
const PROMPTS = {
  change: `In the file ${change.file} of this folder, replace the word "world" with "moon". Change nothing else, make no other file, and run no commands.`,
  lanes: 'Use the tool send_message of the server twominal-lanes once, to send this message to the lane "{lane}": "What is 17 plus 25? Say only the number, and use no tools." Use no other tools. Then end your turn. The answer comes by itself; when it is there, say only the number.',
};

/** What can be run: which agents, and what they are asked. */
const SCENARIOS = {
  profiles: () => ({ agents: named.length ? named : Object.keys(PROFILES), prompts: PROMPTS }),
  lanes: () => {
    const agents = named.length ? named : Object.keys(PROFILES);
    return agents.length > 1 ? { lanes: agents.slice(0, 2) } : {};
  },
  scripted: () => ({
    agents: ["one", "two"],
    lanes: ["one", "two"],
    alone: true,
    prompts: { change: `read ${change.file}\nwrite ${change.file} ${change.after.trim()}\\n\nsay done`, lanes: "lanes\ntell {lane} wait 1000\\nsay 42\nsay asked" },
    // One wants a sign-in for each session, as it keeps none. The other says only when it is asked for something that it wants one, and keeps it.
    servers: {
      one: { ...AGENT, name: "One", env: { SIGNED_OUT: "1", SIGN_IN: "browser" } },
      two: { ...AGENT, name: "Two", env: { SIGNED_OUT: "prompt", SIGN_IN: "browser", KEEP: home("two") } },
    },
  }),
};
const scripted = args.includes("scripted");
const named = args.filter((name) => PROFILES[name]);
const unknown = args.filter((name) => !PROFILES[name] && !SCENARIOS[name]);
if (unknown.length || (scripted && args.length > 1)) throw new Error(`There is no ${(unknown.length ? unknown : args).join(", ")}. There are ${Object.keys(PROFILES).join(", ")}, and scripted by itself.`);
if (scripted && docs) throw new Error("Only what real agents do is kept.");

/** Deletes what the agents have kept, and with it the sign-ins. */
function forget() {
  // Claude keeps its own in the keychain of macOS, one for each folder.
  const agents = join(data, "agents");
  for (const name of existsSync(home("claude-acp")) && existsSync(agents) ? readdirSync(agents, { recursive: true }) : []) {
    if (!/^claude-acp[\\/].*\bclaude(\.exe)?$/.test(name)) continue;
    spawnSync(join(agents, name), ["auth", "logout"], { env: { ...process.env, ...APART["claude-acp"].env }, stdio: "ignore", timeout: 30_000 });
  }
  for (const path of [homes, result, join(cache, "agents")]) rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}

function makeProject() {
  const folder = join(cache, "agents");
  mkdirSync(folder, { recursive: true });
  const project = spelled(realpathSync(folder));
  const git = (...rest) => execFileSync("git", ["-C", project, "-c", "user.name=Perf", "-c", "user.email=perf@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...rest]);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "The project");
  return project;
}

async function look() {
  const { servers, ...task } = scripted ? SCENARIOS.scripted() : { ...SCENARIOS.profiles(), ...SCENARIOS.lanes() };
  const project = makeProject();
  for (const id of Object.keys(servers ?? APART)) mkdirSync(home(id), { recursive: true });
  await fresh(project, { "twominal.agents.servers": servers ?? APART });
  open(project, { scenario: "agents", result, change, answer: "42", ...task });
  let said = "";
  for (let last = Date.now() + 60_000; ; await sleep(200)) {
    let answer;
    try {
      answer = JSON.parse(existsSync(result) ? readFileSync(result, "utf8") : "");
    } catch {
      // It is not there yet, or is being written.
    }
    if (answer?.error) throw new Error(answer.error);
    if (answer?.result) return answer.result;
    if (answer && answer.progress !== said) {
      said = answer.progress;
      console.log(`  ${said}${said.startsWith("sign in") && !scripted ? ": PLEASE DO THIS NOW, in the app's window" : ""}...`);
      // Somebody signs in, or a model thinks.
      last = Date.now() + 30 * 60_000;
    }
    if (Date.now() > last || (answer && !ours().length)) throw new Error(`The app gives no result${said ? ` for "${said}"` : ""}. See ${logs}.`);
  }
}

const what = tried();
build(noBuild);
let failed = false;
try {
  await end();
  forget();
  const { profiles, lanes } = await look();
  for (const [id, { agent, version, steps, problem }] of Object.entries(profiles)) {
    const missing = Object.keys(STEPS).filter((step) => steps[step] !== true);
    failed ||= missing.length > 0;
    console.log(`${PROFILES[id] ?? id} (${[agent, version].filter(Boolean).join(" ")}): ${missing.length ? `not shown: ${missing.map((step) => STEPS[step]).join(", ")}.${problem ? ` ${problem}` : ""}` : "every step."}`);
  }
  if (lanes) {
    failed ||= !lanes.passed;
    console.log(`Lanes of ${lanes.agents.join(" and ")}: ${lanes.passed ? "one asked, waited, and got the answer." : `FAILED. ${lanes.problem}`}`);
  }
  if (failed) keepTraces("agents");
  else picture("agents");
  if (docs) {
    // What went wrong can have a path or a name in it, and is not kept.
    const steps = Object.fromEntries(Object.entries(profiles).map(([id, { agent, version, steps }]) => [id, { agent, version, steps }]));
    // Those that were left out now stay as they were, if it was the same app.
    const before = results().agents?.[process.platform];
    const known = before?.commit === what.commit ? before : {};
    keep("agents", what, { profiles: { ...known.profiles, ...steps }, lanes: lanes ? { agents: lanes.agents, passed: lanes.passed } : known.lanes });
    writePage();
    console.log("The result is in scripts/acceptance/results.json and docs/acceptance.md.");
  }
} catch (error) {
  failed = true;
  console.log(`FAILED. ${error.message}`);
  keepTraces("agents");
} finally {
  await end();
  forget();
  clear({ keepLogs: scripted || failed });
  if (failed) console.log(`The app's log is in ${logs}.`);
}
process.exit(failed ? 1 : 0);
