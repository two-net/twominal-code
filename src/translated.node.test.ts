// The interface can be translated (SRS ACC-5). This reads the source, as
// `npm run l10n` does.

import { describe, expect, it } from "vitest";
import { update, wrongPlaces } from "../scripts/l10n/run.mjs";
import { look, lookNative } from "../scripts/l10n/texts.mjs";

const page = (source: string) => look({ name: "src/some.tsx", source });
const forgotten = (source: string) => page(source).forgotten.map(({ text }) => text);

describe("what is found in the source (ACC-5)", () => {
  it("collects the texts that are looked up", () => {
    const { texts, problems } = page(`
      t("Save");
      tIn("verb", "Open");
      plural(files.length, "1 file in {1}", "{0} files in {1}", folder);
      <p>{tParts("See {0}.", <a>{t("the log")}</a>)}</p>;`);
    expect(problems).toEqual([]);
    expect(texts.map(({ line: _, ...text }) => text)).toEqual([
      { text: "Save", kind: "t" },
      { text: "Open", kind: "tIn", context: "verb" },
      { text: "{0} files in {1}", kind: "plural", one: "1 file in {1}" },
      { text: "See {0}.", kind: "tParts" },
      { text: "the log", kind: "t" },
    ]);
  });

  it("collects those of the Rust side", () => {
    const { texts, problems } = lookNative({ name: "src-tauri/src/some.rs", source: 'let a = t!("About {0}", name);\n// t!("not this")\nlet b = t!(\n    "He said \\"no\\".\\n"\n);\nlet c = t!(text);' });
    expect(texts).toEqual([
      { text: "About {0}", kind: "t", line: 1 },
      { text: 'He said "no".\n', kind: "t", line: 3 },
    ]);
    expect(problems).toHaveLength(1);
  });

  it("wants a text written out, with a place for each value", () => {
    const wrong = ["t(title)", "t(`Open ${name}`)", 't("Open {0}")', 't("Open", name)', 'plural(n, "1 file", "{0} files", folder)', 't("{0} and {1}", ...names)'];
    expect(wrong.map((source) => page(source).problems.length)).toEqual(wrong.map(() => 1));
  });

  it("sees what people read and is not looked up", () => {
    expect(forgotten('<button title="Save" class="action-button">Keep It</button>')).toEqual(["Save", "Keep It"]);
    expect(forgotten("notifications.error(`Cannot open ${name}`);")).toEqual(["Cannot open {0}"]);
    expect(forgotten('const a = { id: "some.id", title: "save", when: "editorFocus && other" };')).toEqual(["save"]);
    expect(forgotten('if (answer === "Save All" || answer === "Yes") save();')).toEqual(["Save All"]);
    expect(forgotten('if (key === "Enter" || name === "Some Name") log.info("Not for people");')).toEqual([]);
  });
});

describe("the file of a language (ACC-5)", () => {
  const texts = new Map([
    ["Save", { text: "Save", plural: false, places: [] }],
    ["About {0}", { text: "About {0}", plural: false, places: [] }],
    ["{0} files", { text: "{0} files", one: "1 file", plural: true, places: [] }],
  ]);

  it("keeps what is translated, and has what is new and no more", () => {
    expect(update("pl", { Save: "Zapisz", Gone: "Nie ma", "{0} files": { one: "{0} plik" } }, texts)).toEqual({
      "About {0}": "",
      Save: "Zapisz",
      "{0} files": { one: "{0} plik", few: "", many: "", other: "" },
    });
  });

  it("has the values of the English text", () => {
    expect(wrongPlaces({ Save: "Sichern", "About {0}": "Über {0}", "{0} files": { one: "eine Datei", other: "{0} Dateien" } }, texts)).toEqual([]);
    expect(wrongPlaces({ Save: "{0} sichern", "About {0}": "Über", "{0} files": { one: "", other: "{1} Dateien" } }, texts)).toEqual(["Save", "About {0}", "{0} files"]);
  });
});
