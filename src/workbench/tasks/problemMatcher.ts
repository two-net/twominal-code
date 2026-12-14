// Problem matchers (SRS WB-12): read a task's output and turn lines that
// report problems into markers. A port of VS Code's problemMatcher.ts and
// problemCollectors.ts (MIT): the same patterns, the built-in matchers
// ($tsc and $tsc-watch come from VS Code's TypeScript extension), the same
// rules for custom matchers in tasks.json, and the same handling of
// background (watch) tasks.

import { toDisposable, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { resolvePath } from "../../base/paths";

export type FileLocation = "absolute" | "relative" | "autoDetect" | "search";
export type ApplyTo = "allDocuments" | "openDocuments" | "closedDocuments";
/** Monaco's marker severities. */
export const Severity = { Error: 8, Warning: 4, Info: 2 } as const;
export type SeverityValue = (typeof Severity)[keyof typeof Severity];

export interface ProblemPattern {
  regexp: RegExp;
  /** "file": the problem is about the whole file. */
  kind?: "file" | "location";
  file?: number;
  location?: number;
  line?: number;
  character?: number;
  endLine?: number;
  endCharacter?: number;
  severity?: number;
  code?: number;
  message?: number;
  loop?: boolean;
}

export interface WatchingPattern {
  regexp: RegExp;
  file?: number;
}

export interface SearchLocation {
  include?: string | string[];
  exclude?: string | string[];
}

export interface ProblemMatcher {
  owner: string;
  source?: string;
  applyTo: ApplyTo;
  fileLocation: FileLocation;
  /** The folder relative paths are under (variables resolved before running), or where to search. */
  filePrefix?: string | SearchLocation;
  pattern: ProblemPattern | ProblemPattern[];
  severity?: SeverityValue;
  watching?: { activeOnStart: boolean; beginsPattern: WatchingPattern; endsPattern: WatchingPattern };
}

export interface MarkerData {
  severity: SeverityValue;
  message: string;
  code?: string;
  source?: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

// ---- Built-in patterns and matchers ----

const location = "location" as const;

export const NAMED_PATTERNS: Record<string, ProblemPattern | ProblemPattern[]> = {
  msCompile: {
    regexp: /^\s*(?:\s*\d+>)?(\S.*?)(?:\((\d+|\d+,\d+|\d+,\d+,\d+,\d+)\))?\s*:\s+(?:(\S+)\s+)?((?:fatal +)?error|warning|info)\s+(\w+\d+)?\s*:\s*(.*)$/,
    kind: location,
    file: 1,
    location: 2,
    severity: 4,
    code: 5,
    message: 6,
  },
  "gulp-tsc": { regexp: /^([^\s].*)\((\d+|\d+,\d+|\d+,\d+,\d+,\d+)\):\s+(\d+)\s+(.*)$/, kind: location, file: 1, location: 2, code: 3, message: 4 },
  cpp: { regexp: /^(\S.*)\((\d+|\d+,\d+|\d+,\d+,\d+,\d+)\):\s+(error|warning|info)\s+(C\d+)\s*:\s*(.*)$/, kind: location, file: 1, location: 2, severity: 3, code: 4, message: 5 },
  csc: { regexp: /^(\S.*)\((\d+|\d+,\d+|\d+,\d+,\d+,\d+)\):\s+(error|warning|info)\s+(CS\d+)\s*:\s*(.*)$/, kind: location, file: 1, location: 2, severity: 3, code: 4, message: 5 },
  vb: { regexp: /^(\S.*)\((\d+|\d+,\d+|\d+,\d+,\d+,\d+)\):\s+(error|warning|info)\s+(BC\d+)\s*:\s*(.*)$/, kind: location, file: 1, location: 2, severity: 3, code: 4, message: 5 },
  lessCompile: { regexp: /^\s*(.*) in file (.*) line no. (\d+)$/, kind: location, message: 1, file: 2, line: 3 },
  jshint: { regexp: /^(.*):\s+line\s+(\d+),\s+col\s+(\d+),\s(.+?)(?:\s+\((\w)(\d+)\))?$/, kind: location, file: 1, line: 2, character: 3, message: 4, severity: 5, code: 6 },
  "jshint-stylish": [
    { regexp: /^(.+)$/, kind: location, file: 1 },
    { regexp: /^\s+line\s+(\d+)\s+col\s+(\d+)\s+(.+?)(?:\s+\((\w)(\d+)\))?$/, line: 1, character: 2, message: 3, severity: 4, code: 5, loop: true },
  ],
  "eslint-compact": { regexp: /^(.+):\sline\s(\d+),\scol\s(\d+),\s(Error|Warning|Info)\s-\s(.+)\s\((.+)\)$/, file: 1, kind: location, line: 2, character: 3, severity: 4, message: 5, code: 6 },
  "eslint-stylish": [
    { regexp: /^((?:[a-zA-Z]:)*[./\\]+.*?)$/, kind: location, file: 1 },
    { regexp: /^\s+(\d+):(\d+)\s+(error|warning|info)\s+(.+?)(?:\s\s+(.*))?$/, line: 1, character: 2, severity: 3, message: 4, code: 5, loop: true },
  ],
  go: { regexp: /^([^:]*: )?((.:)?[^:]*):(\d+)(:(\d+))?: (.*)$/, kind: location, file: 2, line: 4, character: 6, message: 7 },
  // From VS Code's TypeScript extension.
  tsc: { regexp: /^([^\s].*)[(:](\d+)[,:](\d+)(?:\):\s+|\s+-\s+)(error|warning|info)\s+TS(\d+)\s*:\s*(.*)$/, kind: location, file: 1, line: 2, character: 3, severity: 4, code: 5, message: 6 },
};

export interface NamedMatcher extends ProblemMatcher {
  name: string;
  label: string;
}

const named = (name: string, label: string, m: Omit<ProblemMatcher, "pattern"> & { pattern: string }): NamedMatcher => ({ ...m, name, label, pattern: NAMED_PATTERNS[m.pattern]! });

export const NAMED_MATCHERS: Record<string, NamedMatcher> = Object.fromEntries(
  [
    named("msCompile", t("Microsoft compiler problems"), { owner: "msCompile", source: "cpp", applyTo: "allDocuments", fileLocation: "absolute", pattern: "msCompile" }),
    named("lessCompile", t("Less problems"), { owner: "lessCompile", source: "less", applyTo: "allDocuments", fileLocation: "absolute", pattern: "lessCompile", severity: Severity.Error }),
    named("gulp-tsc", t("Gulp TSC Problems"), { owner: "typescript", source: "ts", applyTo: "closedDocuments", fileLocation: "relative", filePrefix: "${workspaceFolder}", pattern: "gulp-tsc" }),
    named("jshint", t("JSHint problems"), { owner: "jshint", source: "jshint", applyTo: "allDocuments", fileLocation: "absolute", pattern: "jshint" }),
    named("jshint-stylish", t("JSHint stylish problems"), { owner: "jshint", source: "jshint", applyTo: "allDocuments", fileLocation: "absolute", pattern: "jshint-stylish" }),
    named("eslint-compact", t("ESLint compact problems"), { owner: "eslint", source: "eslint", applyTo: "allDocuments", fileLocation: "absolute", filePrefix: "${workspaceFolder}", pattern: "eslint-compact" }),
    named("eslint-stylish", t("ESLint stylish problems"), { owner: "eslint", source: "eslint", applyTo: "allDocuments", fileLocation: "absolute", pattern: "eslint-stylish" }),
    named("go", t("Go problems"), { owner: "go", source: "go", applyTo: "allDocuments", fileLocation: "relative", filePrefix: "${workspaceFolder}", pattern: "go" }),
    named("tsc", t("TypeScript problems"), { owner: "typescript", source: "ts", applyTo: "closedDocuments", fileLocation: "relative", filePrefix: "${cwd}", pattern: "tsc" }),
    {
      ...named("tsc-watch", t("TypeScript problems (watch mode)"), { owner: "typescript", source: "ts", applyTo: "closedDocuments", fileLocation: "relative", filePrefix: "${cwd}", pattern: "tsc" }),
      watching: {
        activeOnStart: true,
        beginsPattern: {
          regexp: /^\s*(?:message TS6032:|\[?\D*.{1,2}[:.].{1,2}[:.].{1,2}\D*(├\D*\d{1,2}\D+┤)?(?:\]| -)) (Starting compilation in watch mode|File change detected\. Starting incremental compilation)\.\.\./,
        },
        endsPattern: {
          regexp: /^\s*(?:message TS6042:|\[?\D*.{1,2}[:.].{1,2}[:.].{1,2}\D*(├\D*\d{1,2}\D+┤)?(?:\]| -)) (?:Compilation complete\.|Found \d+ errors?\.) Watching for file changes\./,
        },
      },
    },
    {
      ...named("tsgo-watch", t("TypeScript problems (tsgo watch mode)"), { owner: "typescript", source: "ts", applyTo: "closedDocuments", fileLocation: "relative", filePrefix: "${cwd}", pattern: "tsc" }),
      watching: { activeOnStart: true, beginsPattern: { regexp: /^build starting at .*$/ }, endsPattern: { regexp: /^build finished in .*$/ } },
    },
  ].map((m) => [m.name, m]),
);

// ---- Those of extensions ----

/** Names that can be given more than once: the last one counts, and an earlier one is back when it goes. */
class Names<T> {
  private readonly given = new Map<string, { value: T }[]>();

  constructor(private readonly own: Readonly<Record<string, T>>) {}

  get(name: string): T | undefined {
    return this.given.get(name)?.at(-1)?.value ?? (Object.hasOwn(this.own, name) ? this.own[name] : undefined);
  }

  add(name: string, value: T): Disposable {
    const entry = { value };
    this.given.set(name, [...(this.given.get(name) ?? []), entry]);
    return toDisposable(() => this.given.set(name, (this.given.get(name) ?? []).filter((other) => other !== entry)));
  }
}

const patterns = new Names(NAMED_PATTERNS);
const matchers = new Names(NAMED_MATCHERS);

/** An entry of `contributes.problemPatterns`: one pattern, or several lines under `patterns`. */
export function contributePattern(entry: PatternConfig & { name?: unknown; patterns?: unknown }, report: (message: string) => void): Disposable | undefined {
  if (typeof entry.name !== "string" || !entry.name) return void report(t("A problem pattern needs a name."));
  const pattern = patternOf(Array.isArray(entry.patterns) ? (entry.patterns as PatternConfig[]) : entry, report);
  return pattern && patterns.add(entry.name, pattern);
}

/** An entry of `contributes.problemMatchers`. Tasks name it with a `$`. */
export function contributeMatcher(entry: MatcherConfig & { name?: unknown; label?: unknown }, report: (message: string) => void): Disposable | undefined {
  const { name } = entry;
  if (typeof name !== "string" || !name) return void report(t("A problem matcher needs a name."));
  const matcher = parseMatcher(entry, report);
  return matcher && matchers.add(name, { ...matcher, name, label: typeof entry.label === "string" ? entry.label : name });
}

// ---- Matchers written in tasks.json ----

/** A problem matcher as tasks.json writes it. */
export interface MatcherConfig {
  base?: string;
  owner?: string;
  source?: string;
  severity?: string;
  applyTo?: string;
  fileLocation?: string | [string, ...unknown[]];
  pattern?: string | PatternConfig | PatternConfig[];
  background?: BackgroundConfig;
  watching?: BackgroundConfig;
}

interface PatternConfig {
  regexp?: string;
  kind?: string;
  file?: number;
  location?: number;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  severity?: number;
  code?: number;
  message?: number;
  loop?: boolean;
}

interface BackgroundConfig {
  activeOnStart?: boolean;
  beginsPattern?: string | { regexp?: string; file?: number };
  endsPattern?: string | { regexp?: string; file?: number };
}

let ownerCount = 0;

function regexpOf(value: unknown, report: (message: string) => void): RegExp | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return new RegExp(value);
  } catch {
    report(t("Error: The string {0} is not a valid regular expression.", value));
    return undefined;
  }
}

function parsePattern(value: PatternConfig, setDefaults: boolean, report: (message: string) => void): ProblemPattern | undefined {
  const regexp = regexpOf(value.regexp, report);
  if (!regexp) {
    if (value.regexp === undefined) report(t("The problem pattern is missing a regular expression."));
    return undefined;
  }
  const result: ProblemPattern = { regexp };
  if (value.kind === "file" || value.kind === "location") result.kind = value.kind;
  const copy = (key: keyof ProblemPattern, from: keyof PatternConfig) => {
    if (typeof value[from] === "number") (result as unknown as Record<string, unknown>)[key] = value[from];
  };
  copy("file", "file");
  copy("location", "location");
  copy("line", "line");
  copy("character", "column");
  copy("endLine", "endLine");
  copy("endCharacter", "endColumn");
  copy("severity", "severity");
  copy("code", "code");
  copy("message", "message");
  if (typeof value.loop === "boolean") result.loop = value.loop;
  if (setDefaults) {
    const defaults: Partial<ProblemPattern> = result.location !== undefined || result.kind === "file" ? { file: 1, message: 0 } : { file: 1, line: 2, character: 3, message: 0 };
    for (const [k, v] of Object.entries(defaults)) if ((result as unknown as Record<string, unknown>)[k] === undefined) (result as unknown as Record<string, unknown>)[k] = v;
  }
  return result;
}

function validPatterns(values: ProblemPattern[], report: (message: string) => void): boolean {
  const kind = values[0]?.kind ?? "location";
  const has = (key: keyof ProblemPattern) => values.some((p) => p[key] !== undefined);
  if (!(has("file") && has("message"))) {
    report(t("The problem pattern is invalid. It must have at least have a file and a message."));
    return false;
  }
  if (kind === "location" && !(has("location") || has("line"))) {
    report(t('The problem pattern is invalid. It must either have kind: "file" or have a line or location match group.'));
    return false;
  }
  return true;
}

function patternOf(value: MatcherConfig["pattern"], report: (message: string) => void): ProblemPattern | ProblemPattern[] | undefined {
  if (typeof value === "string") {
    const found = value.startsWith("$") ? patterns.get(value.slice(1)) : undefined;
    if (!found) report(t("Error: the pattern with the identifier {0} doesn't exist.", value));
    return found;
  }
  if (Array.isArray(value)) {
    const lines: ProblemPattern[] = [];
    for (const [i, p] of value.entries()) {
      const pattern = parsePattern(p, false, report);
      if (!pattern) return undefined;
      if (i < value.length - 1 && pattern.loop) {
        pattern.loop = false;
        report(t("The loop property is only supported on the last line matcher."));
      }
      lines.push(pattern);
    }
    if (lines.length === 0) return undefined;
    lines[0]!.kind ??= "location";
    return validPatterns(lines, report) ? lines : undefined;
  }
  if (value && typeof value === "object") {
    const pattern = parsePattern(value, true, report);
    if (!pattern) return undefined;
    pattern.kind ??= "location";
    return validPatterns([pattern], report) ? pattern : undefined;
  }
  return undefined;
}

function severityOf(value: string | undefined): SeverityValue | undefined {
  switch (value?.toLowerCase()) {
    case "error":
      return Severity.Error;
    case "warning":
    case "warn":
      return Severity.Warning;
    case "info":
    case "information":
      return Severity.Info;
    default:
      return undefined;
  }
}

function watchingOf(value: BackgroundConfig | undefined, report: (message: string) => void): ProblemMatcher["watching"] {
  if (!value) return undefined;
  const one = (p: BackgroundConfig["beginsPattern"]): WatchingPattern | undefined => {
    if (typeof p === "string") {
      const regexp = regexpOf(p, report);
      return regexp ? { regexp } : undefined;
    }
    const regexp = regexpOf(p?.regexp, report);
    return regexp ? { regexp, file: typeof p?.file === "number" ? p.file : undefined } : undefined;
  };
  const beginsPattern = one(value.beginsPattern);
  const endsPattern = one(value.endsPattern);
  if (!beginsPattern || !endsPattern) return undefined;
  return { activeOnStart: !!value.activeOnStart, beginsPattern, endsPattern };
}

/** A matcher from tasks.json (`"$tsc"`, or an object, possibly with a `base`). */
export function parseMatcher(value: string | MatcherConfig, report: (message: string) => void = () => {}): ProblemMatcher | undefined {
  if (typeof value === "string") {
    const found = value.startsWith("$") ? matchers.get(value.slice(1)) : undefined;
    if (!found) report(t("Error: the problem matcher {0} is unknown.", value));
    return found ? { ...found } : undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const owner = typeof value.owner === "string" ? value.owner : `external-${++ownerCount}`;
  const applyTo: ApplyTo = value.applyTo === "openDocuments" || value.applyTo === "closedDocuments" ? value.applyTo : "allDocuments";
  let fileLocation: FileLocation | undefined;
  let filePrefix: ProblemMatcher["filePrefix"];
  const location = value.fileLocation;
  if (location === undefined) {
    fileLocation = "relative";
    filePrefix = "${workspaceFolder}";
  } else if (typeof location === "string") {
    if (["absolute", "relative", "autoDetect", "search"].includes(location)) {
      fileLocation = location as FileLocation;
      if (location === "relative" || location === "autoDetect") filePrefix = "${workspaceFolder}";
      else if (location === "search") filePrefix = { include: ["${workspaceFolder}"] };
    }
  } else if (Array.isArray(location) && location.length > 0) {
    const [kind, arg] = location;
    if (kind === "absolute" && location.length === 1) fileLocation = "absolute";
    else if ((kind === "relative" || kind === "autoDetect") && typeof arg === "string" && arg) {
      fileLocation = kind;
      filePrefix = arg;
    } else if (kind === "search") {
      fileLocation = "search";
      filePrefix = (arg as SearchLocation | undefined) ?? { include: ["${workspaceFolder}"] };
    }
  }
  const pattern = value.pattern !== undefined ? patternOf(value.pattern, report) : undefined;
  let severity = value.severity !== undefined ? severityOf(value.severity) : undefined;
  if (value.severity !== undefined && severity === undefined) {
    report(t("Info: unknown severity {0}. Valid values are error, warning and info.", value.severity));
    severity = Severity.Error;
  }
  const watching = watchingOf(value.background ?? value.watching, report);
  let result: ProblemMatcher | undefined;
  if (typeof value.base === "string") {
    const base = value.base.startsWith("$") ? matchers.get(value.base.slice(1)) : undefined;
    if (!base) {
      report(t("Error: the problem matcher {0} is unknown.", value.base));
      return undefined;
    }
    result = { ...base };
    delete (result as Partial<NamedMatcher>).name;
    delete (result as Partial<NamedMatcher>).label;
    if (value.owner !== undefined) result.owner = owner;
    if (value.source !== undefined) result.source = value.source;
    if (value.fileLocation !== undefined && fileLocation) {
      result.fileLocation = fileLocation;
      result.filePrefix = filePrefix;
    }
    if (pattern) result.pattern = pattern;
    if (severity) result.severity = severity;
    if (value.applyTo !== undefined) result.applyTo = applyTo;
  } else if (fileLocation && pattern) {
    result = { owner, applyTo, fileLocation, pattern };
    if (typeof value.source === "string") result.source = value.source;
    if (filePrefix) result.filePrefix = filePrefix;
    if (severity) result.severity = severity;
  } else {
    if (!pattern) report(t("Error: the problem matcher defines no valid pattern."));
    if (!fileLocation) report(t("Error: the problem matcher defines no valid file location."));
    return undefined;
  }
  if (watching) result.watching = watching;
  return result;
}

// ---- Matching lines ----

interface ProblemData {
  kind?: "file" | "location";
  file?: string;
  location?: string;
  line?: string;
  character?: string;
  endLine?: string;
  endCharacter?: string;
  message?: string;
  severity?: string;
  code?: string;
}

interface Match {
  matcher: ProblemMatcher;
  file: string;
  marker: MarkerData;
}

type Field = "file" | "code" | "severity" | "location" | "line" | "character" | "endLine" | "endCharacter";
const FIELDS: Field[] = ["file", "code", "severity", "location", "line", "character", "endLine", "endCharacter"];

function fill(data: ProblemData, pattern: ProblemPattern, matches: RegExpExecArray): void {
  for (const key of FIELDS) {
    const index = pattern[key] as number | undefined;
    if (data[key] === undefined && index !== undefined && index < matches.length && matches[index] !== undefined) {
      data[key] = ["file", "code", "severity", "location"].includes(key) ? matches[index]!.trim() : matches[index];
    }
  }
  // The message of a multi-line problem joins its lines.
  const index = pattern.message;
  if (index !== undefined && index < matches.length && matches[index] !== undefined) {
    const value = matches[index]!.trim();
    data.message = data.message === undefined ? value : `${data.message}\n${value}`;
  }
}

function severityFor(data: ProblemData, matcher: ProblemMatcher): SeverityValue {
  let result = severityOf(data.severity);
  if (result === undefined && data.severity) {
    const value = data.severity;
    if (value === "E") result = Severity.Error;
    else if (value === "W") result = Severity.Warning;
    else if (value === "I" || /^(hint|note)$/i.test(value)) result = Severity.Info;
  }
  return result ?? matcher.severity ?? Severity.Error;
}

const MAX_COLUMN = 2 ** 31 - 1;

function locationOf(data: ProblemData): Pick<MarkerData, "startLineNumber" | "startColumn" | "endLineNumber" | "endColumn"> | undefined {
  const make = (line: number, column?: number, endLine?: number, endColumn?: number) => {
    if (column !== undefined && endColumn !== undefined) return { startLineNumber: line, startColumn: column, endLineNumber: endLine || line, endColumn };
    if (column !== undefined) return { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column };
    return { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: MAX_COLUMN };
  };
  if (data.kind === "file") return { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };
  if (data.location) {
    if (!/(\d+|\d+,\d+|\d+,\d+,\d+,\d+)/.test(data.location)) return undefined;
    const parts = data.location.split(",").map((p) => parseInt(p, 10));
    return parts.length > 3 ? make(parts[0]!, parts[1], parts[2], parts[3]) : make(parts[0]!, parts[1]);
  }
  if (!data.line) return undefined;
  const n = (v: string | undefined) => (v ? parseInt(v, 10) : undefined);
  return make(parseInt(data.line, 10), n(data.character), n(data.endLine), n(data.endCharacter));
}

function toMatch(data: ProblemData, matcher: ProblemMatcher): Match | undefined {
  const where = locationOf(data);
  if (!data.file || !where || !data.message) return undefined;
  const marker: MarkerData = { severity: severityFor(data, matcher), message: data.message, ...where };
  if (data.code !== undefined) marker.code = data.code;
  if (matcher.source !== undefined) marker.source = matcher.source;
  return { matcher, file: data.file, marker };
}

class LineMatcher {
  private readonly patterns: ProblemPattern[];
  /** A looping last pattern's data so far. */
  private data: ProblemData | undefined;

  constructor(readonly matcher: ProblemMatcher) {
    this.patterns = Array.isArray(matcher.pattern) ? matcher.pattern : [matcher.pattern];
  }

  get matchLength(): number {
    return this.patterns.length;
  }

  handle(lines: string[], start: number): { match?: Match; continue: boolean } {
    let data: ProblemData = { kind: this.patterns[0]!.kind };
    for (let i = 0; i < this.patterns.length; i++) {
      const pattern = this.patterns[i]!;
      const matches = pattern.regexp.exec(lines[start + i]!);
      if (!matches) return { continue: false };
      if (pattern.loop && i === this.patterns.length - 1) {
        this.data = { ...data };
        data = { ...data };
      }
      fill(data, pattern, matches);
    }
    if (this.patterns.length === 1 && data.kind === "location" && !data.location && !data.line && data.file) data.kind = "file";
    const loop = !!this.patterns[this.patterns.length - 1]!.loop;
    if (!loop) this.data = undefined;
    return { match: toMatch(data, this.matcher), continue: loop };
  }

  /** The next line of a looping pattern. */
  next(line: string): Match | undefined {
    const pattern = this.patterns[this.patterns.length - 1]!;
    const matches = this.data ? pattern.regexp.exec(line) : null;
    if (!matches || !this.data) {
      this.data = undefined;
      return undefined;
    }
    const data = { ...this.data };
    fill(data, pattern, matches);
    return toMatch(data, this.matcher);
  }
}

/** Where problems go, and what the collector needs to know about files. */
export interface MarkerSink {
  /** The files that have `owner`'s markers now. */
  markedPaths(owner: string): string[];
  set(owner: string, path: string, markers: MarkerData[]): void;
  isOpen(path: string): boolean;
  exists(path: string): Promise<boolean>;
  /** A file under `include` whose path ends with `name` (fileLocation "search"). */
  find?(name: string, include: string[], exclude: string[]): Promise<string | undefined>;
}

/** The file a problem names, by the matcher's fileLocation. */
export async function resolveProblemFile(name: string, matcher: ProblemMatcher, sink: Pick<MarkerSink, "exists" | "find">): Promise<string> {
  // As VS Code: an "absolute" name that is not gets a leading "/".
  const absolute = () => resolvePath("/", name);
  switch (matcher.fileLocation) {
    case "relative":
      return typeof matcher.filePrefix === "string" ? resolvePath(matcher.filePrefix, name) : absolute();
    case "autoDetect": {
      if (typeof matcher.filePrefix === "string") {
        const relative = resolvePath(matcher.filePrefix, name);
        if (await sink.exists(relative).catch(() => false)) return relative;
      }
      return absolute();
    }
    case "search": {
      const where = (typeof matcher.filePrefix === "object" ? matcher.filePrefix : undefined) ?? {};
      const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
      const found = await sink.find?.(name, list(where.include), list(where.exclude)).catch(() => undefined);
      return found ?? absolute();
    }
    default:
      return absolute();
  }
}

/**
 * Reads a task's output lines and keeps its markers: those of a run replace
 * the run before's, file by file, and files no longer reported are cleared
 * when the run ends (for a background task: when a cycle between its begin
 * and end patterns ends).
 */
export class ProblemCollector {
  private readonly lineMatchers: LineMatcher[];
  private readonly bufferLength: number;
  private buffer: string[] = [];
  private active: LineMatcher | undefined;
  private tail: Promise<void> = Promise.resolve();
  /** This cycle's markers, by owner and file, without duplicates. */
  private readonly markers = new Map<string, Map<string, Map<string, MarkerData>>>();
  private readonly toClean = new Map<string, Set<string>>();
  private current: { owner: string; path: string } | undefined;
  private readonly activeBackground = new Set<ProblemMatcher>();
  private count = 0;
  /** Called when a background cycle starts and ends (with the problems found). */
  onBackgroundBegin: () => void = () => {};
  onBackgroundEnd: (problems: number) => void = () => {};

  constructor(
    readonly matchers: readonly ProblemMatcher[],
    private readonly sink: MarkerSink,
  ) {
    this.lineMatchers = matchers.map((m) => new LineMatcher(m));
    this.bufferLength = Math.max(1, ...this.lineMatchers.map((m) => m.matchLength));
    if (!this.isBackground) for (const owner of new Set(matchers.map((m) => m.owner))) this.recordToClean(owner);
  }

  /** Whether any matcher watches for begin and end patterns. */
  get isBackground(): boolean {
    return this.matchers.some((m) => m.watching);
  }

  /** Problems found so far. */
  get problems(): number {
    return this.count;
  }

  /** A background task starts: matchers active on start begin a cycle. */
  aboutToStart(): void {
    for (const matcher of this.matchers) {
      if (matcher.watching?.activeOnStart) {
        this.activeBackground.add(matcher);
        this.recordToClean(matcher.owner);
        this.onBackgroundBegin();
      }
    }
  }

  processLine(line: string): void {
    this.tail = this.tail.then(() => this.process(line)).catch(() => undefined);
  }

  /** The output ended: report what is left and clear files no longer reported. */
  async done(): Promise<void> {
    await this.tail;
    this.deliverAll();
    if (this.isBackground) for (const owner of new Set(this.matchers.map((m) => m.owner))) this.recordToCleanIfNone(owner);
    for (const owner of this.toClean.keys()) this.clean(owner);
  }

  private async process(line: string): Promise<void> {
    if (this.isBackground && ((await this.tryBegin(line)) || this.tryFinish(line))) return;
    const match = this.findMatch(line);
    if (!match) return;
    this.count++;
    const owner = match.matcher.owner;
    const path = await resolveProblemFile(match.file, match.matcher, this.sink);
    this.toClean.get(owner)?.delete(path);
    const applies = match.matcher.applyTo === "allDocuments" || (match.matcher.applyTo === "openDocuments") === this.sink.isOpen(path);
    if (!applies) return;
    const files = this.markers.get(owner) ?? new Map<string, Map<string, MarkerData>>();
    this.markers.set(owner, files);
    const list = files.get(path) ?? new Map<string, MarkerData>();
    files.set(path, list);
    list.set(JSON.stringify(match.marker), match.marker);
    if (this.current && (this.current.owner !== owner || this.current.path !== path)) this.deliver(this.current.owner, this.current.path);
    this.current = { owner, path };
  }

  private findMatch(line: string): Match | undefined {
    if (this.active) {
      const next = this.active.next(line);
      if (next) return next;
      this.buffer = [];
      this.active = undefined;
    }
    this.buffer.push(line);
    if (this.buffer.length > this.bufferLength) this.buffer.shift();
    for (let start = 0; start < this.buffer.length; start++) {
      const length = this.buffer.length - start;
      for (const matcher of this.lineMatchers) {
        if (matcher.matchLength !== length) continue;
        const result = matcher.handle(this.buffer, start);
        if (result.match) {
          if (result.continue) this.active = matcher;
          this.buffer = [];
          return result.match;
        }
      }
    }
    return undefined;
  }

  private async tryBegin(line: string): Promise<boolean> {
    let begun = false;
    for (const matcher of this.matchers) {
      const watching = matcher.watching;
      const matches = watching?.beginsPattern.regexp.exec(line);
      if (!watching || !matches || this.activeBackground.has(matcher)) continue;
      this.activeBackground.add(matcher);
      begun = true;
      this.onBackgroundBegin();
      this.deliverCurrent();
      this.markers.clear();
      this.count = 0;
      const file = watching.beginsPattern.file !== undefined ? matches[watching.beginsPattern.file] : undefined;
      if (file) {
        const path = await resolveProblemFile(file, matcher, this.sink);
        this.toClean.set(matcher.owner, new Set([...(this.toClean.get(matcher.owner) ?? []), ...this.sink.markedPaths(matcher.owner).filter((p) => p === path)]));
      } else {
        this.recordToClean(matcher.owner);
      }
    }
    return begun;
  }

  private tryFinish(line: string): boolean {
    let finished = false;
    for (const matcher of this.matchers) {
      if (!matcher.watching?.endsPattern.regexp.exec(line)) continue;
      if (this.activeBackground.delete(matcher)) {
        this.deliverAll();
        this.current = undefined;
        this.clean(matcher.owner);
        this.onBackgroundEnd(this.count);
        this.markers.clear();
        finished = true;
      }
    }
    return finished;
  }

  private recordToClean(owner: string): void {
    this.toClean.set(owner, new Set(this.sink.markedPaths(owner)));
  }

  private recordToCleanIfNone(owner: string): void {
    if (!this.toClean.has(owner)) this.toClean.set(owner, new Set());
  }

  private clean(owner: string): void {
    for (const path of this.toClean.get(owner) ?? []) this.sink.set(owner, path, []);
    this.toClean.delete(owner);
  }

  private deliver(owner: string, path: string): void {
    const list = this.markers.get(owner)?.get(path);
    if (list) this.sink.set(owner, path, [...list.values()]);
  }

  private deliverCurrent(): void {
    if (this.current) this.deliver(this.current.owner, this.current.path);
    this.current = undefined;
  }

  private deliverAll(): void {
    for (const [owner, files] of this.markers) for (const path of files.keys()) this.deliver(owner, path);
    this.current = undefined;
  }
}

/** Terminal output without colours and other escape sequences, as matchers expect. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g, "");
}

/** Splits streamed text into lines, keeping the unfinished end for later. */
export class LineSplitter {
  private partial = "";

  push(text: string): string[] {
    const parts = (this.partial + text).split("\n");
    this.partial = parts.pop() ?? "";
    return parts.map((l) => l.replace(/\r+$/, "").replace(/.*\r(?=.)/, ""));
  }

  flush(): string[] {
    const rest = this.partial;
    this.partial = "";
    return rest ? [rest.replace(/\r+$/, "")] : [];
  }
}
