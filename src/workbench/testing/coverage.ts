// What the tests of a run covered (SRS EXT-6): in numbers by file and
// folder, and line by line in the editor.

import { signal } from "@preact/signals";
import type { CountData, CoverageDetail, Executed } from "../../extension-host/protocol/tests";
import type { FileCoverage, TestResult } from "./results";

/** The result whose coverage is shown. */
export const shownCoverage = signal<TestResult | undefined>(undefined);

const ran = (executed: Executed) => executed === true || Number(executed) > 0;

export type Percent = "totalCoverage" | "statement" | "minimum";
/** Between 0 and 1. With nothing to cover, all of it is. */
export function percentOf({ statements, branches, declarations }: Pick<FileCoverage, "statements" | "branches" | "declarations">, how: Percent = "totalCoverage"): number {
  const part = ([covered, total]: CountData) => (total ? covered / total : 1);
  if (how === "statement") return part(statements);
  const all = [statements, ...(branches ? [branches] : []), ...(declarations ? [declarations] : [])];
  if (how === "minimum") return Math.min(...all.map(part));
  return part(sum(all));
}

export const sum = (counts: readonly CountData[]): CountData => counts.reduce<CountData>(([a, b], [covered, total]) => [a + covered, b + total], [0, 0]);

/** Not "100%" before all is covered. */
export const percentText = (part: number): string => `${part === 1 ? 100 : Math.min(99.99, Math.floor(part * 10_000) / 100)}%`;

interface LineCoverage {
  /** From 1. */
  line: number;
  state: "covered" | "partial" | "uncovered";
  text: string;
}

/** What to show at each line that has something to cover. */
export function coveredLines(details: readonly CoverageDetail[]): LineCoverage[] {
  const lines = new Map<number, { ran: boolean; missed: boolean; texts: string[] }>();
  const add = (line: number, executed: Executed, text: string) => {
    const one = lines.get(line) ?? { ran: false, missed: false, texts: [] };
    if (ran(executed)) one.ran = true;
    else one.missed = true;
    one.texts.push(text);
    lines.set(line, one);
  };
  const times = (executed: Executed) => (typeof executed === "number" ? (executed === 1 ? "1 time" : `${executed} times`) : "");
  const said = (what: string, executed: Executed) => (ran(executed) ? `${what} was run${times(executed) && ` ${times(executed)}`}.` : `${what} was not run.`);
  for (const detail of details) {
    const line = detail.range[0] + 1;
    if (detail.kind === "declaration") {
      add(line, detail.executed, said(`\`${detail.name}\``, detail.executed));
      continue;
    }
    // A statement may have others inside, which have lines of their own.
    add(line, detail.executed, said("This statement", detail.executed));
    for (const [i, branch] of detail.branches.entries()) add(branch.range ? branch.range[0] + 1 : line, branch.executed, said(`The branch ${branch.label ? `\`${branch.label}\`` : i + 1}`, branch.executed));
  }
  return [...lines].map(([line, one]) => ({ line, state: one.ran ? (one.missed ? ("partial" as const) : ("covered" as const)) : ("uncovered" as const), text: [...new Set(one.texts)].join("  \n") })).sort((a, b) => a.line - b.line);
}

/** A folder, or a file with its coverage. */
export interface CoverageNode {
  /** The path from the top. */
  id: string;
  name: string;
  file?: FileCoverage;
  children: CoverageNode[];
  statements: CountData;
  branches?: CountData;
  declarations?: CountData;
}

/** Puts files into their folders. A folder with only one folder in it is shown with it. */
export function coverageTree(files: readonly { path: string; file: FileCoverage }[]): CoverageNode[] {
  interface Folder {
    folders: Map<string, Folder>;
    files: { name: string; path: string; file: FileCoverage }[];
  }
  const folder = (): Folder => ({ folders: new Map(), files: [] });
  const top = folder();
  for (const { path, file } of files) {
    const parts = path.split(/[\\/]/).filter(Boolean);
    let at = top;
    for (const part of parts.slice(0, -1)) {
      if (!at.folders.has(part)) at.folders.set(part, folder());
      at = at.folders.get(part)!;
    }
    at.files.push({ name: parts.at(-1) ?? path, path, file });
  }
  const total = (children: readonly CoverageNode[]) => {
    const of = (what: "branches" | "declarations") => {
      const counts = children.flatMap((child) => (child[what] ? [child[what]] : []));
      return counts.length ? sum(counts) : undefined;
    };
    return { statements: sum(children.map(({ statements }) => statements)), branches: of("branches"), declarations: of("declarations") };
  };
  const nodes = ({ folders, files: own }: Folder, above: string): CoverageNode[] => [
    ...[...folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, inside]) => {
      let shown = name;
      let one = inside;
      while (!one.files.length && one.folders.size === 1) {
        const [[next, only]] = one.folders as unknown as [[string, Folder]];
        shown += `/${next}`;
        one = only;
      }
      const id = `${above}${shown}/`;
      const children = nodes(one, id);
      return { id, name: shown, children, ...total(children) };
    }),
    ...own.sort((a, b) => a.name.localeCompare(b.name)).map(({ name, path, file }) => ({ id: path, name, file, children: [], statements: file.statements, branches: file.branches, declarations: file.declarations })),
  ];
  return nodes(top, "");
}
