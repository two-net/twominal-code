// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { motionLevel } from "../../base/motion";
import workbenchCss from "../workbench.css?raw";

/** All that the app has, also for its pages in frames. */
const sheets = import.meta.glob<string>("../../**/*.css", { query: "?raw", import: "default", eager: true });

const files = new Map<string, string>();
vi.mock("../../platform/ipc", () => ({
  readTextFile: async (path: string) => files.get(path) ?? null,
  writeTextFile: async (path: string, text: string) => void files.set(path, text),
}));
const commands = new Map<string, () => unknown>();
vi.mock("../commands", () => ({ registerCommand: (c: { id: string; run: () => unknown }) => void commands.set(c.id, c.run) }));
const reduceMonacoMotion = vi.fn();
vi.mock("../services", () => ({ reduceMonacoMotion }));

/** The system's preference, as `prefers-reduced-motion` gives it. */
const media = Object.assign(new EventTarget(), { matches: false });
window.matchMedia = () => media as unknown as MediaQueryList;
function systemReduces(reduce: boolean): void {
  media.matches = reduce;
  media.dispatchEvent(new Event("change"));
}

const { configuration } = await import("../config/configuration");
const { settingSchema } = await import("../config/schema");
const { currentQuickInput } = await import("../quickinput/quickinput");
const { MOTION_SETTING, startMotion } = await import("./motionContribution");

const USER = "/user/settings.json";
const WORKSPACE = "/work/.vscode/settings.json";
async function userSettings(settings: object): Promise<void> {
  files.set(USER, JSON.stringify(settings));
  await configuration.loadUser(USER);
}
const saved = () => JSON.parse(files.get(USER) || "{}");

startMotion();

beforeEach(async () => {
  systemReduces(false);
  await userSettings({});
  await configuration.loadWorkspace(undefined);
});

describe("the motion level", () => {
  it("follows the system by default, as it changes (ANI-4)", () => {
    expect(settingSchema(MOTION_SETTING)?.default).toBe("system");
    expect(motionLevel.value).toBe("full");
    systemReduces(true);
    expect(motionLevel.value).toBe("reduced");
    systemReduces(false);
    expect(motionLevel.value).toBe("full");
  });

  it("is what the user chose, whatever the system says", async () => {
    for (const level of ["full", "reduced", "off"]) {
      await userSettings({ [MOTION_SETTING]: level });
      for (const reduce of [true, false]) {
        systemReduces(reduce);
        expect(motionLevel.value).toBe(level);
      }
    }
  });

  it("is not a workspace's to choose", async () => {
    files.set(WORKSPACE, JSON.stringify({ [MOTION_SETTING]: "off", "workbench.reduceMotion": "on" }));
    await configuration.loadWorkspace(WORKSPACE);
    expect(motionLevel.value).toBe("full");
  });

  it("reaches the style sheet and Monaco", async () => {
    const root = document.documentElement;
    await userSettings({ [MOTION_SETTING]: "off" });
    expect(root.dataset.motion).toBe("off");
    expect(root.classList.contains("monaco-reduce-motion")).toBe(true);
    expect(reduceMonacoMotion).toHaveBeenLastCalledWith(true);
    await userSettings({});
    expect(root.dataset.motion).toBe("full");
    expect([...root.classList]).toEqual(["monaco-enable-motion"]);
    expect(reduceMonacoMotion).toHaveBeenLastCalledWith(false);
  });

  it("is saved by its command, the default as no setting", async () => {
    const choose = async (label: string) => {
      const done = commands.get("twominal.motion.select")!();
      await vi.waitFor(() => expect(currentQuickInput.value?.items.value.length).toBe(4));
      const session = currentQuickInput.value!;
      session.onAccept(session.items.value.find((i) => i.label === label), { sideways: false });
      await done;
    };
    await choose("Off");
    expect(saved()).toEqual({ [MOTION_SETTING]: "off" });
    expect(motionLevel.value).toBe("off");
    await choose("System");
    expect(saved()).toEqual({});
  });
});

/** Every rule of a style sheet without nesting, but for at-rules. */
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim().replace(/\s+/g, " "), body }));
const seconds = (value: string) => [...value.matchAll(/([\d.]+)(ms|s)\b/g)].map(([, n, unit]) => Number(n) / (unit === "ms" ? 1000 : 1));
const declared = (body: string, property: string) => [...body.matchAll(new RegExp(`(?:^|[;\\s])${property}\\s*:([^;]*)`, "g"))].map((m) => m[1]);

describe("the style sheet", () => {
  it("has no transition over 200 ms (ANI-6)", () => {
    const durations = rules(workbenchCss).flatMap(({ selector, body }) =>
      [...declared(body, "transition"), ...declared(body, "transition-duration")].flatMap((value) => value.split(",").map((part) => ({ selector, duration: seconds(part)[0] ?? 0 }))),
    );
    expect(durations.length).toBeGreaterThan(5);
    for (const { selector, duration } of durations) expect(duration, selector).toBeLessThanOrEqual(0.2);
  });

  it("gives everything that runs on and on a still form", () => {
    const endless = rules(workbenchCss).filter(({ body }) => /infinite/.test(declared(body, "animation").join()));
    expect(endless.length).toBeGreaterThan(0);
    const still = rules(workbenchCss).filter(({ selector, body }) => selector.startsWith(':root:not([data-motion="full"])') && /animation:\s*none/.test(body));
    for (const { selector } of endless) {
      const name = selector.match(/\.[\w-]+/)![0];
      expect(still.some((rule) => rule.selector.includes(name)), selector).toBe(true);
    }
  });

  it("has nothing that flashes more than three times a second (ANI-7)", () => {
    expect(Object.keys(sheets).length).toBeGreaterThan(3);
    const all = Object.values(sheets).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
    /** How often something gets brighter in one round: at most at every second step. */
    const flashes = new Map([...all.matchAll(/@keyframes ([\w-]+) \{((?:[^{}]*\{[^{}]*\})*)/g)].map(([, name, steps]) => [name, Math.ceil(steps.split("{").length / 2)]));
    const repeated = rules(all).flatMap(({ selector, body }) => declared(body, "animation").filter((value) => /infinite/.test(value)).map((value) => ({ selector, value })));
    expect(repeated.length).toBeGreaterThan(4);
    for (const { selector, value } of repeated) {
      const name = [...flashes.keys()].find((one) => value.split(/\s+/).includes(one));
      expect(name, selector).toBeDefined();
      expect(flashes.get(name!)! / seconds(value)[0], selector).toBeLessThanOrEqual(3);
    }
    // Nothing else repeats: neither by another property, nor in a script.
    expect(all).not.toMatch(/animation-iteration-count|steps\(/);
  });
});
