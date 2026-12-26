// @vitest-environment happy-dom
import { renderMarkdown } from "monaco-editor/base/browser/markdownRenderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ extensionsAsset: vi.fn(), extensionsPicture: vi.fn(), readFile: vi.fn() }));
vi.mock("../../platform/ipc", () => ipc);

import { loadPictures, setPicturesAside } from "./pictures";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
const made: Blob[] = [];
let revoked: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  made.length = 0;
  revoked = [];
  ipc.extensionsPicture.mockResolvedValue(PNG);
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => `blob:${made.push(blob as Blob)}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((address) => void revoked.push(address));
});
afterEach(() => vi.restoreAllMocks());

/** As the page of an extension draws it. */
const draw = (value: string) =>
  renderMarkdown({ value, supportHtml: true }, { markedExtensions: [{ hooks: { postprocess: setPicturesAside } }], sanitizerConfig: { remoteImageIsAllowed: () => false } }).element;
const asked = () => ipc.extensionsPicture.mock.calls.map(([url]) => url as string);
const settled = () => new Promise((done) => setTimeout(done, 0));

describe("pictures in a README", () => {
  it("come through the app, from Markdown and from HTML", async () => {
    const root = draw('![one](https://a.example/1.png?x=1&y=2)\n\n<p align="center"><img src="https://b.example/2.gif" width="40" alt="two"></p>\n\n[![badge](https://c.example/badge)](https://c.example)');
    const images = [...root.querySelectorAll("img")];
    // The page itself must not ask for any of them.
    expect(images.map((img) => img.getAttribute("src"))).toEqual([null, null, null]);
    loadPictures(root);
    expect(asked()).toEqual(["https://a.example/1.png?x=1&y=2", "https://b.example/2.gif", "https://c.example/badge"]);
    await settled();
    expect(images.map((img) => img.getAttribute("src"))).toEqual(["blob:1", "blob:2", "blob:3"]);
    expect(images.map((img) => img.getAttribute("alt"))).toEqual(["one", "two", "badge"]);
    expect(images[1].getAttribute("width")).toBe("40");
    expect(made.map((blob) => blob.type)).toEqual(["image/png", "image/gif", "image/png"]);
  });

  // The sanitizer takes out the rest, but it does not work in a window that is only simulated.
  it("are only taken over https", () => {
    const root = draw('![a](http://a.example/1.png)\n\n<img src="file:///etc/passwd" data-href="http://b.example/2.png">\n\n<img src="https://c.example/3.png">\n\n<img alt="none">');
    loadPictures(root);
    expect(asked()).toEqual(["https://c.example/3.png"]);
  });

  it("know an SVG by what is in it", async () => {
    ipc.extensionsPicture.mockResolvedValue(new TextEncoder().encode('\n<svg xmlns="http://www.w3.org/2000/svg"/>').buffer);
    loadPictures(draw("![badge](https://a.example/version-1.0)"));
    await settled();
    expect(made.map((blob) => blob.type)).toEqual(["image/svg+xml"]);
  });

  it("leave their text if they do not come, and go with the page", async () => {
    ipc.extensionsPicture.mockRejectedValueOnce(new Error("no network"));
    const root = draw("![one](https://a.example/1.png) ![two](https://a.example/2.png)");
    const drop = loadPictures(root);
    await settled();
    expect([...root.querySelectorAll("img")].map((img) => [img.alt, img.getAttribute("src")])).toEqual([
      ["one", null],
      ["two", "blob:1"],
    ]);
    drop();
    expect(revoked).toEqual(["blob:1"]);
    // What comes after the page is gone is not kept.
    loadPictures(draw("![three](https://a.example/3.png)"))();
    await settled();
    expect(made).toHaveLength(1);
  });
});
