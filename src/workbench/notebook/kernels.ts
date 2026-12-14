// What runs the cells of notebooks (SRS EXT-15): kernels of extensions. A
// notebook has one at a time, which it keeps. Extensions say when a cell
// starts and ends and what comes out of it.

import { signal } from "@preact/signals";
import { t } from "../../base/l10n";
import type { KernelData, RunState } from "../../extension-host/protocol/notebooks";
import { errorMessage } from "../../platform/ipc";
import { announce } from "../accessibility/announce";
import { executeCommand } from "../commands";
import { notifications } from "../notifications/notifications";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { workspaceMemento } from "../session/session";
import { requestTrust } from "../trust/trust";
import type { Notebook } from "./notebookFile";
import { nameOfCell, type Cell } from "./notebookModel";

/** How long extensions may take to start before the user is told that there is no kernel. */
const LOOK_LIMIT = 15_000;

export interface Kernel {
  readonly handle: number;
  readonly data: KernelData;
  /** The notebooks that it says it is the right one for, by their addresses. */
  readonly preferredFor: ReadonlySet<string>;
}

/** What the extensions have now, by number. */
export const kernels = signal<ReadonlyMap<number, Kernel>>(new Map());
/** What is done with them. */
export interface KernelHost {
  run(kernel: Kernel, notebook: Notebook, cells: readonly Cell[]): Promise<void>;
  interrupt(kernel: Kernel, notebook: Notebook): Promise<void>;
  /** Tells that nobody waits for these cells. */
  cancel(notebook: Notebook, cells: readonly Cell[]): void;
}
let host: KernelHost | undefined;
/** Without one, extensions do not run, and nothing else does either. */
export function setKernelHost(next: KernelHost | undefined): void {
  host = next;
  if (!next) kernels.value = new Map();
}

export function putKernel(handle: number, data: KernelData): void {
  kernels.value = new Map(kernels.peek()).set(handle, { handle, data, preferredFor: kernels.peek().get(handle)?.preferredFor ?? new Set() });
}
export function dropKernel(handle: number): void {
  kernels.value = new Map([...kernels.peek()].filter(([other]) => other !== handle));
}
export function setPreferred(handle: number, uri: string, preferred: boolean): void {
  const kernel = kernels.peek().get(handle);
  if (!kernel) return;
  const preferredFor = new Set(kernel.preferredFor);
  if (preferred) preferredFor.add(uri);
  else preferredFor.delete(uri);
  kernels.value = new Map(kernels.peek()).set(handle, { ...kernel, preferredFor });
}

// ---- Which one a notebook has ----

const CHOSEN_KEY = "notebook.kernels";
/** Chosen kernels that are kept, the last ones first. */
const CHOSEN_LIMIT = 100;
type Chosen = [notebook: string, kernel: string][];
/** The kernels' ids by the notebooks' keys. */
const chosen = signal<ReadonlyMap<string, string>>(new Map());
export function startKernels(): void {
  chosen.value = new Map(workspaceMemento.get<Chosen>(CHOSEN_KEY));
}

/** Those for a notebook, the ones that say they are right for it first. */
export function kernelsFor(notebook: Notebook): Kernel[] {
  const uri = notebook.resource.toString();
  return [...kernels.value.values()].filter(({ data }) => data.type === notebook.type).sort((a, b) => Number(b.preferredFor.has(uri)) - Number(a.preferredFor.has(uri)) || a.data.label.localeCompare(b.data.label));
}
/** The one that it has, if that is there. */
export function kernelOf(notebook: Notebook): Kernel | undefined {
  const id = chosen.value.get(notebook.key);
  return id === undefined ? undefined : kernelsFor(notebook).find(({ data }) => data.id === id);
}
export function selectKernel(notebook: Notebook, id: string): void {
  if (chosen.peek().get(notebook.key) === id) return;
  const next = new Map(chosen.peek());
  next.delete(notebook.key);
  chosen.value = next.set(notebook.key, id);
  // A notebook without a file has the same name as another one next time.
  workspaceMemento.set(CHOSEN_KEY, [...next].filter(([key]) => !key.includes(":untitled:")).slice(-CHOSEN_LIMIT) satisfies Chosen);
}

interface KernelItem extends QuickPickItem {
  id?: string;
}
/** Asks for a kernel. Undefined if the user wants none. */
export async function pickKernel(notebook: Notebook): Promise<Kernel | undefined> {
  const uri = notebook.resource.toString();
  const current = kernelOf(notebook);
  const items = kernelsFor(notebook).map(
    (kernel): KernelItem => ({
      id: kernel.data.id,
      label: kernel.data.label,
      description: [kernel.data.description, kernel === current && t("Currently selected")].filter(Boolean).join(" • ") || undefined,
      detail: kernel.data.detail,
      icon: kernel.preferredFor.has(uri) ? "star-full" : undefined,
    }),
  );
  items.push({ label: t("Find Extensions for Kernels..."), separator: items.length ? "" : undefined, icon: "extensions" });
  const wanted = await quickInput.pick(items, { placeholder: items.length > 1 ? t("Select a kernel for '{0}'", notebook.name.peek()) : t("No extension that is running has a kernel for this notebook"), activeItem: items.find(({ id }) => id === current?.data.id) ?? items[0] });
  if (!wanted) return undefined;
  if (!wanted.id) return void (await executeCommand("workbench.extensions.search", "notebook kernel"));
  selectKernel(notebook, wanted.id);
  return kernelOf(notebook);
}

/** The kernel that it has, or will have when it runs because no other one fits. */
export function likelyKernel(notebook: Notebook): Kernel | undefined {
  const all = kernelsFor(notebook);
  const preferred = all.filter(({ preferredFor }) => preferredFor.has(notebook.resource.toString()));
  return kernelOf(notebook) ?? (all.length === 1 ? all[0] : preferred.length === 1 ? preferred[0] : undefined);
}
let whenThere: (type: string) => Promise<unknown> = async () => undefined;
/** `wait` is over when the extensions with kernels for a type of notebook run, as far as they will. */
export function setKernelFinder(wait: typeof whenThere): void {
  whenThere = wait;
}
/** The notebooks that wait for that. */
export const lookingForKernels = signal<ReadonlySet<Notebook>>(new Set());
async function lookForKernels(notebook: Notebook): Promise<void> {
  lookingForKernels.value = new Set(lookingForKernels.peek()).add(notebook);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise((done) => (timer = setTimeout(done, LOOK_LIMIT)));
  await Promise.race([whenThere(notebook.type).catch(() => undefined), limit]);
  clearTimeout(timer);
  const rest = new Set(lookingForKernels.peek());
  rest.delete(notebook);
  lookingForKernels.value = rest;
}

/** The kernel to run with. The user is asked if several fit. */
async function kernelToRun(notebook: Notebook): Promise<Kernel | undefined> {
  if (!kernelsFor(notebook).length) await lookForKernels(notebook);
  const only = likelyKernel(notebook);
  if (!only) return pickKernel(notebook);
  selectKernel(notebook, only.data.id);
  return only;
}

// ---- Running ----

/** Runs cells in their order. Text and languages that the kernel does not know are left out. */
export async function runCells(notebook: Notebook, cells: readonly Cell[]): Promise<void> {
  const code = cells.filter((cell) => cell.isCode && !cell.run.peek());
  if (!code.length || !(await requestTrust("The cells of a notebook are programs."))) return;
  const kernel = await kernelToRun(notebook);
  if (!kernel || !host) return;
  const { languages } = kernel.data;
  const known = languages?.length ? code.filter((cell) => languages.includes(cell.language.peek())) : code;
  if (!known.length) {
    notifications.warn(t("The kernel “{0}” cannot run cells in {1}.", kernel.data.label, [...new Set(code.map((cell) => cell.language.peek()))].join(", ")));
    return;
  }
  // They wait until the kernel says something about them, or is done without.
  const waiting = { state: "waiting" } as const;
  for (const cell of known) cell.run.value = waiting;
  try {
    await host.run(kernel, notebook, known);
  } catch (error) {
    notifications.error(t("The kernel “{0}” could not run the cells: {1}", kernel.data.label, errorMessage(error)));
  }
  for (const cell of known) if (cell.run.peek() === waiting) cell.run.value = undefined;
}

/** Ends what runs. Most kernels can only end all of it. */
export async function interrupt(notebook: Notebook, cells: readonly Cell[] = notebook.cells.peek()): Promise<void> {
  const running = cells.filter((cell) => cell.run.peek());
  const kernel = kernelOf(notebook);
  if (!running.length || !host) return;
  if (!kernel?.data.interrupts) return host.cancel(notebook, running);
  try {
    await host.interrupt(kernel, notebook);
  } catch (error) {
    notifications.error(t("The kernel “{0}” could not be interrupted: {1}", kernel.data.label, errorMessage(error)));
  }
}

/** What the extension says about a run. */
export function setRun(notebook: Notebook, cell: Cell, state: RunState): void {
  const { executionOrder, timing, success } = cell.summary.peek() ?? {};
  switch (state.kind) {
    case "waiting":
      cell.run.value = { state: "waiting" };
      break;
    case "started": {
      const since = state.time ?? Date.now();
      cell.run.value = { state: "running", since };
      // How the last run went is over.
      notebook.setSummary(cell, { executionOrder });
      break;
    }
    case "order":
      notebook.setSummary(cell, { executionOrder: state.order, success, timing });
      break;
    case "ended": {
      const run = cell.run.peek();
      const startTime = run?.state === "running" ? run.since : undefined;
      cell.run.value = undefined;
      notebook.setSummary(cell, { executionOrder, success: state.success, timing: startTime === undefined || state.time === undefined ? undefined : { startTime, endTime: state.time } });
      // When many ran, only the last and those that failed.
      if (state.success !== undefined) announce(`${nameOfCell(notebook, cell)}: ${state.success ? t("succeeded") : t("failed")}`, { about: state.success ? "cells" : `cell ${cell.handle}` });
    }
  }
}
