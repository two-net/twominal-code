// @vitest-environment happy-dom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { makePdf, type PdfParts } from "../../../scripts/perf/pdf.mjs";
import type { PdfFile } from "./pdfFile";

const disk = new Map<string, Uint8Array>();
vi.mock("../../platform/ipc", async (original) => {
  const info = (path: string) => ({ kind: "file", size: disk.get(path)!.length, mtime: 1, readonly: false, symlink: false });
  return { ...(await original<object>()), stat: async (path: string) => info(path), readFile: async (path: string) => disk.get(path)!.slice() };
});
vi.mock("../output/output", () => ({ mainLog: { info: () => undefined, warn: () => undefined, error: () => undefined } }));

const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings({ get: () => undefined as never, onDidChange: () => ({ dispose() {} }) });
const { monaco } = await import("../../editor-core/monaco");
const { pdfFiles } = await import("./pdfFile");
const { PdfPages } = await import("./pdfPages");
type Pages = InstanceType<typeof PdfPages>;

beforeAll(() => {
  // Nothing is drawn here, and nothing has a size. PDF.js only needs to get to the fields.
  const contextOf = (canvas: HTMLCanvasElement) => {
    const context: unknown = new Proxy({ canvas } as Record<string, unknown>, { get: (kept, name: string) => kept[name] ?? (() => context), set: (kept, name: string, value) => ((kept[name] = value), true) });
    return context;
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return contextOf(this) as never;
  });
  for (const [name, size] of [["clientWidth", 800], ["clientHeight", 1000], ["offsetHeight", 1000], ["offsetWidth", 800]] as const) Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => size });
});
const shown: Pages[] = [];
afterEach(() => {
  for (const pages of shown.splice(0)) pages.dispose();
  document.body.replaceChildren();
});

const openLink = vi.fn();
async function show(name: string, parts: PdfParts = { form: true }): Promise<Pages> {
  const path = `/work/${name}`;
  disk.set(path, makePdf(parts));
  const file = await pdfFiles.open(monaco.Uri.file(path), async () => undefined);
  const parent = document.body.appendChild(document.createElement("div"));
  const pages = new PdfPages(parent, file, file.reading.peek().hold(), name, { place: { page: 1 }, zoom: 1 }, openLink);
  shown.push(pages);
  await vi.waitFor(() => expect(pages.element.querySelectorAll(".annotationLayer section").length).toBeGreaterThan(0), 5000);
  return pages;
}
const fields = ({ element }: Pages) => [...element.querySelectorAll<HTMLInputElement>("[data-element-id]")];
const named = (pages: Pages, name: string) => fields(pages).filter((field) => field.name === name);
const values = (pages: Pages) => fields(pages).map((field) => (["checkbox", "radio"].includes(field.type) ? field.checked : field.value));

it("keeps two PDFs apart whose fields have the same ids (WB-17)", async () => {
  const [one, two] = [await show("one.pdf"), await show("two.pdf")];
  expect(fields(one).map(({ dataset }) => dataset.elementId)).toEqual(fields(two).map(({ dataset }) => dataset.elementId));
  expect(named(one, "name")[0]!.getAttribute("aria-label")).toBe("name");
  expect(named(one, "colour").map((field) => field.getAttribute("aria-label"))).toEqual(["colour, Red", "colour, Blue"]);
  const before = values(two);
  for (const [name, text] of [["name", "Ann"], ["twice", "both"]] as const) {
    const [field] = named(two, name);
    field!.value = text;
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  }
  named(two, "agree")[0]!.click();
  named(two, "colour")[1]!.click();
  // PDF.js looks for the other place of a field in the whole window, and finds the first PDF.
  expect(values(one)).toEqual(before);
  expect(named(two, "twice").map(({ value }) => value)).toEqual(["both", "both"]);
  expect([named(two, "agree")[0]!.checked, ...named(two, "colour").map(({ checked }) => checked)]).toEqual([true, false, true]);
});

it("undoes and does again what was filled in, in the fields (WB-17)", async () => {
  const pages = await show("undo.pdf");
  const file = (pages as unknown as { file: PdfFile }).file;
  const before = values(pages);
  named(pages, "agree")[0]!.click();
  named(pages, "colour")[1]!.click();
  const after = values(pages);
  expect(after).not.toEqual(before);
  file.undo();
  file.undo();
  expect([values(pages), file.dirty.value]).toEqual([before, false]);
  file.redo();
  file.redo();
  expect([values(pages), file.dirty.value]).toEqual([after, true]);
});

it("asks before a link leads to the web, and starts no program (WB-17)", async () => {
  const pages = await show("links.pdf", { pages: [["One"], ["Two"]], links: true });
  const links = [...pages.element.querySelectorAll<HTMLAnchorElement>(".linkAnnotation a")];
  // The one that would start /bin/sh is no link at all, or leads nowhere.
  expect(links.length).toBeGreaterThanOrEqual(2);
  const followed: string[] = [];
  document.addEventListener("click", (e) => e.defaultPrevented || followed.push((e.target as HTMLAnchorElement).href));
  for (const link of links) link.click();
  expect(openLink.mock.calls).toEqual([["https://example.com/a?b=c"]]);
  expect(followed).toEqual([]);
  expect(pages.element.innerHTML).not.toContain("/bin/sh");
  expect(links.map((link) => link.title || link.getAttribute("aria-label"))).toEqual(expect.arrayContaining(["Link in the PDF", "https://example.com/a?b=c"]));
});
