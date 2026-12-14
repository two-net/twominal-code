// Key mappings (SRS VIM-9): reads them from settings, and matches the keys
// pressed against them before the Vim engine sees them.
//
// The engine has mappings of its own, but takes a complete short one over a
// longer one that has only begun: its `<Space>` would hide `<Space>w`. This
// matcher waits, as Vim does. Insert mode uses the engine's, which can take
// back letters that were typed while a mapping was still possible.

import { t } from "../../base/l10n";

export const MAP_MODES = ["normal", "visual", "operatorPending", "insert"] as const;
export type MapMode = (typeof MAP_MODES)[number];

export interface MappedCommand {
  command: string;
  args?: unknown;
}

/** Keys to press instead, which are not mapped again, or commands to run. */
export type Action = { keys: string[] } | { commands: MappedCommand[] };

export interface Mapping {
  keys: string[];
  action: Action;
  /** A default waits for its next key without a time limit, as Vim's own keys do. */
  isDefault: boolean;
}

export type Keymap = Record<MapMode, Mapping[]>;
/** What the setting and the default keymap hold: keys → what they do, for each mode. */
export type KeymapSource = Partial<Record<MapMode, Record<string, unknown>>>;

/** Other spellings of the engine's key names, in lower case. */
const KEY_NAMES: Record<string, string> = {
  cr: "CR", return: "CR", enter: "CR",
  esc: "Esc", escape: "Esc",
  bs: "BS", backspace: "BS",
  del: "Del", delete: "Del",
  ins: "Ins", insert: "Ins",
  tab: "Tab", space: "Space",
  left: "Left", right: "Right", up: "Up", down: "Down",
  home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
};
/** Names for characters that a mapping cannot always write as they are. */
const CHARACTERS: Record<string, string> = { lt: "<", bar: "|", bslash: "\\" };

/**
 * One spelling for each key: `<c-F>` and `<C-f>` are the same key, and so are
 * `<S-a>` and `A`. Undefined for a name that is no key.
 */
export function canonicalKey(key: string): string | undefined {
  if (key === " ") return "<Space>";
  if ([...key].length === 1) return key;
  const match = /^<((?:[casm]-)*)(.+)>$/is.exec(key);
  if (!match) return undefined;
  const modifiers = new Set(match[1].toUpperCase().split("-").filter(Boolean).map((m) => (m === "M" ? "A" : m)));
  let name = match[2];
  const lower = name.toLowerCase();
  if ([...name].length > 1) {
    const named = KEY_NAMES[lower] ?? CHARACTERS[lower] ?? (/^f([1-9]|1\d|2[0-4])$/.test(lower) ? lower.toUpperCase() : undefined);
    if (!named) return undefined;
    name = named;
  }
  const isCharacter = [...name].length === 1;
  if (isCharacter) {
    if (modifiers.has("C") || modifiers.has("A")) name = name.toLowerCase();
    else if (modifiers.delete("S")) name = name.toUpperCase();
    if (name === " ") name = "Space";
  }
  const prefix = ["C", "A", "S"].filter((m) => modifiers.has(m)).join("-");
  if (prefix) return `<${prefix}-${name}>`;
  return [...name].length === 1 ? name : `<${name}>`;
}

/** Splits a mapping such as `<leader>ff` into its keys. Undefined if a name in it is no key. */
export function parseKeys(text: string, leader = "\\"): string[] | undefined {
  const keys: string[] = [];
  for (const part of text.match(/<[^<>\s]+>|[\s\S]/gu) ?? []) {
    if (/^<leader>$/i.test(part)) {
      const leaderKeys = parseKeys(leader, "");
      if (!leaderKeys?.length) return undefined;
      keys.push(...leaderKeys);
    } else if (/^<nop>$/i.test(part)) continue;
    else {
      const key = canonicalKey(part);
      if (!key) return undefined;
      keys.push(key);
    }
  }
  return keys;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCommand = (value: unknown): value is MappedCommand => isObject(value) && typeof value.command === "string" && !!value.command;

function readAction(value: unknown, leader: string): Action | undefined {
  if (typeof value === "string") {
    const keys = parseKeys(value, leader);
    return keys && { keys };
  }
  const commands = Array.isArray(value) ? value : [value];
  return commands.length && commands.every(isCommand) ? { commands: commands.map((c) => ({ command: c.command, args: c.args })) } : undefined;
}

/** Puts the user's mappings over the defaults. `problems` says what is wrong with those left out. */
export function readKeymap(defaults: KeymapSource, user: unknown, leader: string): { keymap: Keymap; problems: string[] } {
  const problems: string[] = [];
  const maps: Record<MapMode, Map<string, Mapping>> = { normal: new Map(), visual: new Map(), operatorPending: new Map(), insert: new Map() };
  if (!parseKeys(leader, "")?.length) {
    problems.push(t("\"{0}\" is not a key, so <leader> is \\.", leader));
    leader = "\\";
  }
  const add = (mode: MapMode, entries: Record<string, unknown>, isDefault: boolean) => {
    for (const [text, value] of Object.entries(entries)) {
      const keys = parseKeys(text, leader);
      if (!keys?.length) {
        problems.push(t('{0}: "{1}" is not a key or a sequence of keys.', mode, text));
        continue;
      }
      const id = keys.join("\0");
      if (value === null) {
        maps[mode].delete(id);
        continue;
      }
      const action = readAction(value, leader);
      if (action) maps[mode].set(id, { keys, action, isDefault });
      else problems.push(t('{0}: "{1}" must map to keys, a command, a list of commands or null.', mode, text));
    }
  };
  for (const mode of MAP_MODES) if (defaults[mode]) add(mode, defaults[mode], true);
  if (isObject(user)) {
    for (const [mode, entries] of Object.entries(user)) {
      if (!(MAP_MODES as readonly string[]).includes(mode)) problems.push(t('"{0}" is not a mode. The modes are {1}.', mode, MAP_MODES.join(", ")));
      else if (!isObject(entries)) problems.push(t('"{0}" must be an object of keys.', mode));
      else add(mode as MapMode, entries, false);
    }
  } else if (user !== undefined && user !== null) problems.push(t("The keymap must be an object with a mode in each key."));
  const list = (mode: MapMode) => [...maps[mode].values()];
  return { keymap: { normal: list("normal"), visual: list("visual"), operatorPending: list("operatorPending"), insert: list("insert") }, problems };
}

export interface MatcherHost {
  /** The mappings that apply now; none while the engine is in the middle of a command. */
  mappings(): readonly Mapping[];
  /** How long to wait, in milliseconds. */
  timeout(): number;
  /** Gives a key that no mapping took to the engine. */
  press(key: string): void;
  run(action: Action): void;
  /** The keys waiting have changed. */
  pendingChanged?(): void;
}

/** Collects keys while they may still become a mapping. */
export class KeyMatcher {
  private waiting: string[] = [];
  /** The limit for a user's mapping has passed: only defaults are still waited for. */
  private defaultsOnly = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly host: MatcherHost) {}

  /** The keys pressed so far of a mapping, for the status bar. */
  get pending(): string {
    return this.waiting.join("");
  }

  /** Takes a key. False if no mapping has anything to do with it, and none was waiting. */
  feed(key: string): boolean {
    if (!this.waiting.length) {
      const canonical = canonicalKey(key) ?? key;
      if (!this.host.mappings().some((m) => m.keys[0] === canonical)) return false;
    }
    this.waiting.push(key);
    this.settle();
    this.host.pendingChanged?.();
    return true;
  }

  /** Forgets the keys waiting, e.g. because the editor lost the focus. */
  reset(): void {
    clearTimeout(this.timer);
    this.defaultsOnly = false;
    if (!this.waiting.length) return;
    this.waiting = [];
    this.host.pendingChanged?.();
  }

  private settle(expired = false): void {
    clearTimeout(this.timer);
    while (this.waiting.length) {
      const keys = this.waiting.map((k) => canonicalKey(k) ?? k);
      const starts = this.host.mappings().filter((m) => m.keys.length <= keys.length ? m.keys.every((k, i) => k === keys[i]) : keys.every((k, i) => k === m.keys[i]));
      const complete = starts.filter((m) => m.keys.length <= keys.length).sort((a, b) => b.keys.length - a.keys.length)[0];
      const longer = starts.filter((m) => m.keys.length > keys.length && (m.isDefault || !this.defaultsOnly));
      if (longer.length) {
        const limited = !!complete || longer.some((m) => !m.isDefault);
        if (!limited) return;
        if (!expired) {
          this.timer = setTimeout(() => {
            this.settle(true);
            this.host.pendingChanged?.();
          }, this.host.timeout());
          return;
        }
        // Time is up: a complete mapping runs. Without one, a default that has begun is still waited for.
        if (!complete && longer.some((m) => m.isDefault)) {
          this.defaultsOnly = true;
          return;
        }
      }
      expired = false;
      this.defaultsOnly = false;
      // Removed first: running it may press keys or move to another editor.
      if (complete) {
        this.waiting.splice(0, complete.keys.length);
        this.host.run(complete.action);
      } else this.host.press(this.waiting.shift()!);
    }
  }
}
