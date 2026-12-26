// The interface can be translated (SRS ACC-5). This reads the source, as
// `npm run l10n` does.

import { describe, expect, it } from "vitest";
import { update, wrongPlaces } from "../scripts/l10n/run.mjs";
import { look, lookNative, nativeFiles, pageFiles } from "../scripts/l10n/texts.mjs";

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

/** What stays in English, and why: whole files, or the texts in them that match. */
const ENGLISH: Record<string, Record<string, readonly RegExp[]>> = {
  "Agents and the programs that ask them read it, not people": {
    "agent-host/assist.ts": [/^Nothing is changed or run from here/, /^The session has ended\.$/, /^inline assist$/, /^it keeps changing back$/],
    "agent-host/assistText.ts": [],
    "agent-host/extensionTools.ts": [],
    "agent-host/handoffs.ts": [/^Write a handoff/, /^This is a handoff/, /^title$/, /^ (by|on) \{0\}$/],
    "agent-host/harness.ts": [/^Agent$/],
    "agent-host/laneMessages.ts": [
      /^This thread is no lane/, /^There is no (other )?lane/, /^That is your own lane/, /^The message is empty/, /waits for your answer/, /^Lanes may send/, /has your message/,
      /^Its (agent does not start|turn ended)/, /^\(It is done/, /\(The rest is cut/,
    ],
    "agent-host/laneReview.ts": [/^Review the uncommitted changes/, /^, in \{0\}/, /^The files are in/, /^These changed too/],
    "agent-host/laneText.ts": [],
    "agent-host/laneTools.ts": [],
    "agent-host/modelRequests.ts": [],
    "agent-host/modelText.ts": [],
    "agent-host/ownServer.ts": [],
    "agent-host/readOnly.ts": [],
    "agent-host/session.ts": [/^The (session has ended|path is empty|turn was cancelled)\.$/, /^The user rejected this\.$/],
    "agent-host/terminals.ts": [],
  },
  "Protocols have it, or those who write a program for them see it": {
    "agent-host/protocol/v1.ts": [/is missing$/],
    "agent-host/rpc.ts": [/^Unknown method/],
    "extension-host/protocol/codec.ts": [],
    "extension-host/protocol/rpc.ts": [],
    "workbench/extensions/host/ai.ts": [/^Blocked$/],
    "workbench/extensions/host/debug.ts": [/^console$/],
    "workbench/extensions/host/documents.ts": [/^cannot open \{0\}/],
    "workbench/extensions/host/languageData.ts": [/^\p{Lu}\p{Ll}+$/u],
    "workbench/extensions/host/tasks.ts": [/^Workspace$/],
    "workbench/extensions/searchQuery.ts": [/^\p{Lu}[\p{L} ]+$/u],
  },
  "A log has it": {
    "agent-host/sideRecord.ts": [],
    "splash.ts": [/\{1\} ms/],
    "workbench/jsonSchemas.ts": [/^it does not exist$/],
    "workbench/pdf/pdfData.ts": [],
    "workbench/vim/clipboard.ts": [],
    "workbench/vim/controller.ts": [/^a (command|step) failed$/],
  },
  "It can only come from a mistake in the app": {
    "editor-core/fonts.ts": [],
    "editor-core/settings.ts": [],
    "editor-core/textmate.ts": [],
    "workbench/pdf/pdfEngine.ts": [/^No password$/],
  },
  "It is a name, part of an id, or code": {
    "editor-core/fontFeatures.ts": [],
    "editor-core/fontProbe.ts": [],
    "workbench/agents/agentsService.ts": [/^my-agent --acp$/],
    "workbench/agents/participants.ts": [/^model$/],
    "workbench/editor/editorContribution.ts": [/^(Above|Below|First|Second|Third|Fourth|Fifth|Sixth|Seventh|Eighth)$/],
    "workbench/explorer/explorerModel.ts": [/^\{0\} copy\{1\}\{2\}$/],
    "workbench/language/languageContribution.ts": [/^en$/],
    "workbench/motion/hiddenCaret.ts": [],
    "workbench/notifications/notifications.ts": [/^info$/],
    "workbench/quickinput/editorsQuickAccess.ts": [/^edt /],
    "workbench/tasks/taskConfig.ts": [/^(npm|tsc): /],
    "workbench/themes/pageTheme.ts": [/sans-serif$/],
    "workbench/themes/syntax.ts": [],
    "workbench/webviews/page.ts": [],
    // A folder on the disk, where the Rust side looks for it.
    "workbench/window/workspaceCommands.ts": [/^Workspaces$/],
  },
};

describe("the source of the app (ACC-5)", () => {
  const files = pageFiles().map((file) => ({ name: file.name, ...look(file) }));
  const english = new Map(Object.values(ENGLISH).flatMap((some) => Object.entries(some)).map(([name, texts]) => [`src/${name}`, texts]));

  it("has no text for people that is not looked up", () => {
    const left = files.flatMap(({ name, forgotten }) => {
      const allowed = english.get(name);
      return forgotten.filter(({ text }) => !allowed || (allowed.length > 0 && !allowed.some((one) => one.test(text)))).map(({ text, line }) => `${name}:${line}: ${text}`);
    });
    expect(left, 'Write t("...") around it, or say in ENGLISH why it stays as it is').toEqual([]);
  });

  it("has each text written out, with its values", () => {
    const wrong = [...files, ...nativeFiles().map((file) => ({ name: file.name, ...lookNative(file) }))].flatMap(({ name, problems }) => problems.map(({ line, what }) => `${name}:${line}: ${what}`));
    expect(wrong).toEqual([]);
  });

  it("has no exception that nothing needs any more", () => {
    const unused = [...english].flatMap(([name, allowed]) => {
      const texts = files.find((file) => file.name === name)?.forgotten.map(({ text }) => text) ?? [];
      return allowed.length ? allowed.filter((one) => !texts.some((text) => one.test(text))).map((one) => `${name}: ${one}`) : texts.length ? [] : [name];
    });
    expect(unused).toEqual([]);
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
