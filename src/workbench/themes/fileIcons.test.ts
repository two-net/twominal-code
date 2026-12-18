// @vitest-environment happy-dom
// How the explorer draws the icons of the theme in use.
import { describe, expect, it } from "vitest";
import { readFileIconTheme } from "./fileIconTheme";

window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
const { configuration } = await import("../config/configuration");
const { DEFAULT_FILE_ICONS, explorerIcons, FILE_ICONS_SETTING, loadChosenFileIcons, previewFileIcons, registerFileIconTheme, startFileIcons } = await import("./fileIcons");

startFileIcons();
const theme = (id: string, json: object) => registerFileIconTheme({ id, label: id, read: async () => readFileIconTheme({ id, label: id }, JSON.stringify(json), "/ext/theme.json", () => undefined) });
theme("vs-seti", { iconDefinitions: {}, file: "_default", fileExtensions: { ts: "_ts" } });
theme("folders", { iconDefinitions: {}, file: "_file", folder: "_folder" });
theme("arrowless", { iconDefinitions: {}, file: "_file", folder: "_folder", hidesExplorerArrows: true });
const using = async (id: string | null) => {
  previewFileIcons.value = { id };
  await loadChosenFileIcons();
  return explorerIcons.value;
};

describe("the explorer's icons (EXT-11)", () => {
  it("are VS Code's Seti unless the user says otherwise, as in VS Code", () => {
    expect(DEFAULT_FILE_ICONS).toBe("vs-seti");
    expect(configuration.inspect(FILE_ICONS_SETTING).default).toBe("vs-seti");
  });

  it("put a file's icon where a folder's arrow is when folders have none, so names at one level line up", async () => {
    expect(await using("vs-seti")).toEqual({ arrows: true, folders: false, filesInPlaceOfArrows: true });
    expect(await using("twominal")).toEqual({ arrows: true, folders: false, filesInPlaceOfArrows: true });
  });

  it("keep the arrows' place for files when folders have icons too, or nothing has", async () => {
    expect(await using("folders")).toEqual({ arrows: true, folders: true, filesInPlaceOfArrows: false });
    expect(await using("arrowless")).toEqual({ arrows: false, folders: true, filesInPlaceOfArrows: false });
    expect(await using(null)).toEqual({ arrows: true, folders: false, filesInPlaceOfArrows: false });
  });
});
