# Performance

The targets and how they are measured are in [SRS.md](../SRS.md#51-performance). `npm run perf -- --times 3 --docs` writes the part of the system that it runs on.

## macOS

<!-- darwin -->
Measured on 2026-12-15 with Mac14,9 (Apple M2 Pro, 32 GB), macOS 27.2.1 (Darwin 27.2.0), at commit 47994ba, with changes. Where a scenario ran several times, the worst run counts.

| Target | What | Wanted | Measured | |
| --- | --- | --- | --- | --- |
| PERF-1 | Start, median of 10 | ≤ 2 s | 1120 ms | met |
| PERF-1 | Longest frame in the 4 seconds after it, median |  | 33 ms |  |
| PERF-1 | Start with 20 more extensions, median of 10 | ≤ 4 s | 1202 ms | met |
| PERF-2 | Typing in a file of 10,000 lines, median | ≤ 16 ms | 12 ms | met |
| PERF-2 | Typing in a file of 10,000 lines, 99th percentile | ≤ 50 ms | 26 ms | met |
| PERF-2 | The same with every third line changed since the last commit, median | ≤ 16 ms | 11 ms | met |
| PERF-2 | The same with every third line changed since the last commit, 99th percentile | ≤ 50 ms | 24 ms | met |
| PERF-2 | The same in Vim mode, median | ≤ 16 ms | 12 ms | met |
| PERF-2 | The same in Vim mode, 99th percentile | ≤ 50 ms | 29 ms | met |
| PERF-3 | Scrolling the editor, frames a second | ≥ 59 | 60.0 | met |
| PERF-3 | Scrolling the editor, late frames | ≤ 1% | 0.3% | met |
| PERF-3 | Scrolling the Explorer, frames a second | ≥ 59 | 60.0 | met |
| PERF-3 | Scrolling the Explorer, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | Scrolling the terminal, frames a second | ≥ 59 | 60.0 | met |
| PERF-3 | Scrolling the terminal, late frames | ≤ 1% | 0.3% | met |
| PERF-3 | Scrolling a transcript, frames a second | ≥ 59 | 60.0 | met |
| PERF-3 | Scrolling a transcript, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | Longest frame while a terminal gets 400,000 lines |  | 22 ms |  |
| PERF-3 | The side bar comes and goes, frames a second | ≥ 59 | 61.0 | met |
| PERF-3 | The side bar comes and goes, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | The panel comes and goes, frames a second | ≥ 59 | 61.3 | met |
| PERF-3 | The panel comes and goes, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | Going to another tab, frames a second | ≥ 59 | 62.0 | met |
| PERF-3 | Going to another tab, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | The palette comes and goes, frames a second | ≥ 59 | 60.7 | met |
| PERF-3 | The palette comes and goes, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | Splitting an editor and closing it, frames a second | ≥ 59 | 63.9 | met |
| PERF-3 | Splitting an editor and closing it, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | Dark to light and back, frames a second | ≥ 59 | 61.3 | met |
| PERF-3 | Dark to light and back, late frames | ≤ 1% | 0.0% | met |
| PERF-4 | Processor use at rest | < 1% | 0.38% | met |
| PERF-5 | Four lanes at work, frames in the worst second | > 30 | 57.5 | met |
| PERF-5 | The same, scrolling 10,000 items, frames in the worst second | > 30 | 57.2 | met |
| PERF-5 | The same, jumping from end to end, frames in the worst second | > 30 | 53.0 | met |
| PERF-5 | Writing to a lane meanwhile, median |  | 13 ms |  |
| PERF-5 | Writing to a lane meanwhile, 99th percentile |  | 36 ms |  |
| PERF-6 | Opening a text of 50 MB | ≤ 3 s | 527 ms | met |
| PERF-6 | Typing in it, median | ≤ 16 ms | 12 ms | met |
| PERF-6 | Typing in it, 99th percentile | ≤ 50 ms | 41 ms | met |
| PERF-6 | Saving it |  | 48 ms |  |
<!-- /darwin -->

## Windows

<!-- win32 -->
Not measured yet.
<!-- /win32 -->

## Linux

<!-- linux -->
Not measured yet.
<!-- /linux -->

## What the numbers leave out

- **A text box that is in view and has the focus** still costs some 3% of a processor at rest, for example the one for a message to an agent. WebKit animates its caret, and an app cannot turn that off. Use at rest is measured with the focus in the editor.
- **VoiceOver:** while it is on, the caret in the editor and the terminal is left alone, at the same cost.
- **A start after which the system's own file cache is empty** is slower. `npm run perf -- start --purge` measures it, and needs an administrator's password.

## Before the work on it

What the first run measured, at commit 17c3433, on the same computer. Later runs are compared with it. It did not yet record the frames after a start: there the window stood still for 569 ms, which later turned out to be the watching of folders.

| Target | What | Wanted | Measured | |
| --- | --- | --- | --- | --- |
| PERF-1 | Start, median of 10 | ≤ 2 s | 1060 ms | met |
| PERF-1 | Start with 20 more extensions, median of 10 | ≤ 4 s | 1074 ms | met |
| PERF-2 | Typing in a file of 10,000 lines, median | ≤ 16 ms | 12 ms | met |
| PERF-2 | Typing in a file of 10,000 lines, 99th percentile | ≤ 50 ms | 26 ms | met |
| PERF-2 | The same with every third line changed since the last commit, median | ≤ 16 ms | 11 ms | met |
| PERF-2 | The same with every third line changed since the last commit, 99th percentile | ≤ 50 ms | 72 ms | **missed** |
| PERF-2 | The same in Vim mode, median | ≤ 16 ms | 13 ms | met |
| PERF-2 | The same in Vim mode, 99th percentile | ≤ 50 ms | 26 ms | met |
| PERF-3 | Scrolling the editor, frames a second | ≥ 59 | 59.9 | met |
| PERF-3 | Scrolling the editor, late frames | ≤ 1% | 0.3% | met |
| PERF-3 | Scrolling the Explorer, frames a second | ≥ 59 | 60.0 | met |
| PERF-3 | Scrolling the Explorer, late frames | ≤ 1% | 0.3% | met |
| PERF-3 | Scrolling the terminal, frames a second | ≥ 59 | 60.0 | met |
| PERF-3 | Scrolling the terminal, late frames | ≤ 1% | 0.3% | met |
| PERF-3 | Scrolling a transcript, frames a second | ≥ 59 | 57.0 | **missed** |
| PERF-3 | Scrolling a transcript, late frames | ≤ 1% | 2.0% | **missed** |
| PERF-3 | Longest frame while a terminal gets 400,000 lines |  | 2664 ms |  |
| PERF-3 | The side bar comes and goes, frames a second | ≥ 59 | 61.0 | met |
| PERF-3 | The side bar comes and goes, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | The panel comes and goes, frames a second | ≥ 59 | 61.6 | met |
| PERF-3 | The panel comes and goes, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | Going to another tab, frames a second | ≥ 59 | 61.8 | met |
| PERF-3 | Going to another tab, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | The palette comes and goes, frames a second | ≥ 59 | 60.0 | met |
| PERF-3 | The palette comes and goes, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | Splitting an editor and closing it, frames a second | ≥ 59 | 63.3 | met |
| PERF-3 | Splitting an editor and closing it, late frames | ≤ 1% | 0.0% | met |
| PERF-3 | Dark to light and back, frames a second | ≥ 59 | 62.9 | met |
| PERF-3 | Dark to light and back, late frames | ≤ 1% | 0.0% | met |
| PERF-4 | Processor use at rest | < 1% | 4.08% | **missed** |
| PERF-5 | Four lanes at work, frames in the worst second | > 30 | 58.2 | met |
| PERF-5 | The same, scrolling 10,000 items, frames in the worst second | > 30 | 24.9 | **missed** |
| PERF-5 | The same, jumping from end to end, frames in the worst second | > 30 | 18.7 | **missed** |
| PERF-5 | Writing to a lane meanwhile, median |  | 44 ms |  |
| PERF-5 | Writing to a lane meanwhile, 99th percentile |  | 104 ms |  |
| PERF-6 | Opening a text of 50 MB | ≤ 3 s | 538 ms | met |
| PERF-6 | Typing in it, median | ≤ 16 ms | 6 ms | met |
| PERF-6 | Typing in it, 99th percentile | ≤ 50 ms | 66 ms | **missed** |
| PERF-6 | Saving it |  | 43 ms |  |
