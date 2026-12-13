// Says which targets of SRS 5.1 the numbers meet. Of several runs the worst counts.

const ms = (n) => `${Math.round(n)} ms`;
const typed = (name, get) => [
  { target: "PERF-2", what: `${name}, median`, limit: "≤ 16 ms", value: (r) => get(r).latency.median, met: (n) => n <= 16, show: ms, worst: Math.max },
  { target: "PERF-2", what: `${name}, 99th percentile`, limit: "≤ 50 ms", value: (r) => get(r).latency.p99, met: (n) => n <= 50, show: ms, worst: Math.max },
];
const smooth = (name, get) => [
  { target: "PERF-3", what: `${name}, frames a second`, limit: "≥ 59", value: (r) => get(r).fps, met: (n) => n >= 59, show: (n) => n.toFixed(1), worst: Math.min },
  { target: "PERF-3", what: `${name}, late frames`, limit: "≤ 1%", value: (r) => get(r).late, met: (n) => n <= 1, show: (n) => `${n.toFixed(1)}%`, worst: Math.max },
];
const busy = (name, get) => [{ target: "PERF-5", what: `${name}, frames in the worst second`, limit: "> 30", value: (r) => get(r).worstSecond, met: (n) => n > 30, show: (n) => n.toFixed(1), worst: Math.min }];
const as = (target, rows) => rows.map((row) => ({ ...row, target }));

const ROWS = {
  start: [{ target: "PERF-1", what: "Start, median of 10", limit: "≤ 2 s", value: (r) => r.median, met: (n) => n <= 2000, show: ms, worst: Math.max }, { target: "PERF-1", what: "Longest frame in the 4 seconds after it, median", limit: "", value: (r) => r.after, met: () => true, show: ms, worst: Math.max }],
  "start-extensions": [{ target: "PERF-1", what: "Start with 20 more extensions, median of 10", limit: "≤ 4 s", value: (r) => r.median, met: (n) => n <= 4000, show: ms, worst: Math.max }],
  typing: [...typed("Typing in a file of 10,000 lines", (r) => r["src/big.ts"]), ...typed("The same with every third line changed since the last commit", (r) => r["src/changed.ts"]), ...typed("The same in Vim mode", (r) => r.vim)],
  scrolling: [...smooth("Scrolling the editor", (r) => r.editor), ...smooth("Scrolling the Explorer", (r) => r.explorer), ...smooth("Scrolling the terminal", (r) => r.terminal), ...smooth("Scrolling a transcript", (r) => r.transcript), { target: "PERF-3", what: "Longest frame while a terminal gets 400,000 lines", limit: "", value: (r) => r.terminalOutput.longest, met: () => true, show: ms, worst: Math.max }],
  animations: [
    ...smooth("The side bar comes and goes", (r) => r.sideBar),
    ...smooth("The panel comes and goes", (r) => r.panel),
    ...smooth("Going to another tab", (r) => r.tabs),
    ...smooth("The palette comes and goes", (r) => r.palette),
    ...smooth("Splitting an editor and closing it", (r) => r.split),
    ...smooth("Dark to light and back", (r) => r.appearance),
  ],
  idle: [{ target: "PERF-4", what: "Processor use at rest", limit: "< 1%", value: (r) => r.percent, met: (n) => n < 1, show: (n) => `${n.toFixed(2)}%`, worst: Math.max }],
  lanes: [...busy("Four lanes at work", (r) => r.streaming), ...busy("The same, scrolling 10,000 items", (r) => r.scroll), ...busy("The same, jumping from end to end", (r) => r.jumps), ...as("PERF-5", typed("Writing to a lane meanwhile", (r) => r.typing)).map((row) => ({ ...row, limit: "", met: () => true }))],
  large: [{ target: "PERF-6", what: "Opening a text of 50 MB", limit: "≤ 3 s", value: (r) => r.openMs, met: (n) => n <= 3000, show: ms, worst: Math.max }, ...as("PERF-6", typed("Typing in it", (r) => r.typing)), { target: "PERF-6", what: "Saving it", limit: "", value: (r) => r.saveMs, met: () => true, show: ms, worst: Math.max }],
};

/** In docs/performance.md, what follows this is written by hand, and stays. */
export const BY_HAND = "<!-- What follows is written by hand, and stays. -->";

export function report({ machine, date, scenarios }) {
  const rows = Object.entries(ROWS).flatMap(([name, list]) => {
    const runs = scenarios[name];
    if (!runs?.length) return [];
    return list.map(({ target, what, limit, value, met, show, worst }) => {
      const number = worst(...runs.map((run) => value(run) ?? NaN));
      // A number that is not there is not met either.
      const good = Number.isFinite(number) && met(number);
      return { target, what, limit, value: Number.isFinite(number) ? show(number) : "none", outcome: limit ? (good ? "met" : "MISSED") : "" };
    });
  });
  rows.sort((a, b) => a.target.localeCompare(b.target));
  const columns = ["target", "what", "limit", "value", "outcome"];
  const widths = columns.map((column) => Math.max(...rows.map((row) => row[column].length)));
  const table = rows.map((row) => columns.map((column, i) => row[column].padEnd(widths[i])).join("  ").trimEnd()).join("\n");
  const markdown = [
    "# Performance",
    "",
    "Written by `npm run perf -- --docs`. The targets and how they are measured are in [SRS.md](../SRS.md#51-performance).",
    "",
    `Measured on ${date} with ${machine.model} (${machine.processor}, ${machine.memory} GB), ${machine.system}, at commit ${machine.commit}. Where a scenario ran several times, the worst run counts.`,
    "",
    "| Target | What | Wanted | Measured | |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map((row) => `| ${row.target} | ${row.what} | ${row.limit} | ${row.value} | ${row.outcome === "MISSED" ? "**missed**" : row.outcome} |`),
    "",
  ].join("\n");
  return { table, markdown, missed: rows.some(({ outcome }) => outcome === "MISSED") };
}
