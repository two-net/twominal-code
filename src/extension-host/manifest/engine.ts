// Which extensions fit this app's version of the VS Code API (SRS EXT-4).
// `engines.vscode` in a manifest is a range of versions in npm's notation.

import { t } from "../../base/l10n";

/** The version of the VS Code API that this app has: that of `@types/vscode`. */
export const API_VERSION = "1.150.0";

type Triple = [number, number, number];
/** A version that has to be at least, or below, another. */
interface Bound {
  op: ">=" | ">" | "<" | "<=";
  version: Triple;
}

const PART = /^(?:(\d+)|[xX*])$/;

/** "1.2", "1.x" or "1.2.3-insider": the numbers given, up to the first that is left open. */
function numbers(text: string): number[] | undefined {
  const parts = text.replace(/^v/, "").split(/[-+]/)[0].split(".");
  if (parts.length > 3) return undefined;
  const found: number[] = [];
  let open = false;
  for (const part of parts) {
    const match = PART.exec(part);
    if (!match) return undefined;
    if (match[1] === undefined) open = true;
    else if (!open) found.push(Number(match[1]));
  }
  return found;
}

const full = (parts: readonly number[]): Triple => [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];

/** The first version after all that begin with `parts`. */
function after(parts: readonly number[], keep: number): Triple {
  const next = parts.slice(0, keep);
  next[keep - 1]++;
  return full(next);
}

function bounds(comparator: string): Bound[] | undefined {
  const match = /^(\^|~|>=|<=|>|<|=)?(.*)$/.exec(comparator)!;
  const parts = numbers(match[2]);
  if (!parts) return undefined;
  const given = parts.length;
  const low: Bound = { op: ">=", version: full(parts) };
  if (given === 0) return [];
  switch (match[1]) {
    case "^": {
      // What stays is everything up to the first number that is not 0.
      const lead = parts.findIndex((n) => n > 0);
      return [low, { op: "<", version: after(parts, lead < 0 ? given : lead + 1) }];
    }
    case "~":
      return [low, { op: "<", version: after(parts, Math.min(given, 2)) }];
    case ">":
      return [given === 3 ? { op: ">", version: full(parts) } : { op: ">=", version: after(parts, given) }];
    case "<=":
      return [given === 3 ? { op: "<=", version: full(parts) } : { op: "<", version: after(parts, given) }];
    case "<":
      return [{ op: "<", version: full(parts) }];
    case ">=":
      return [low];
    default:
      return given === 3 ? [low, { op: "<=", version: full(parts) }] : [low, { op: "<", version: after(parts, given) }];
  }
}

function compare(a: Triple, b: Triple): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

const HOLDS: Record<Bound["op"], (order: number) => boolean> = { ">=": (n) => n >= 0, ">": (n) => n > 0, "<": (n) => n < 0, "<=": (n) => n <= 0 };

/** Whether a version is in a range; undefined if the range cannot be read. */
export function inRange(version: string, range: string): boolean | undefined {
  const own = numbers(version);
  if (!own) return undefined;
  let holds = false;
  for (const alternative of range.split("||")) {
    const text = alternative
      .trim()
      .replace(/(\^|~|>=|<=|>|<|=)\s+/g, "$1")
      .replace(/(\S+)\s+-\s+(\S+)/g, ">=$1 <=$2");
    for (const comparator of text ? [text.split(/\s+/)] : [["*"]]) {
      const all: Bound[] = [];
      for (const one of comparator) {
        const found = bounds(one);
        if (!found) return undefined;
        all.push(...found);
      }
      holds ||= all.every(({ op, version: limit }) => HOLDS[op](compare(full(own), limit)));
    }
  }
  return holds;
}

/** Why an extension with this `engines.vscode` does not fit, or undefined if it does. */
export function engineProblem(engine: string | undefined, api = API_VERSION): string | undefined {
  if (!engine) return t("Its manifest does not say which version of VS Code it is made for.");
  const fits = inRange(api, engine);
  if (fits === undefined) return t("Its manifest asks for a version of VS Code that cannot be read: {0}.", engine);
  return fits ? undefined : t("It is made for VS Code {0}. This app has the extension API of VS Code {1}.", engine, api);
}

/** Orders versions by their numbers, the older first. A pre-release comes before its version. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((text) => full(numbers(text) ?? []));
  const pre = (text: string) => Number(!/^[^+]*-/.test(text));
  return compare(x, y) || pre(a) - pre(b);
}
