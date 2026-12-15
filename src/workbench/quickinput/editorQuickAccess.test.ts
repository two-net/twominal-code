// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { monaco } from "../../editor-core/monaco";
import { askOnceKnown, documentSymbols } from "./editorQuickAccess";
import { hideQuickInput, quickInput, registerQuickAccessProvider } from "./quickinput";

const symbols = { provideDocumentSymbols: () => [{ name: "found", detail: "", kind: 11, tags: [], range: new monaco.Range(1, 1, 1, 2), selectionRange: new monaco.Range(1, 1, 1, 2) }] };

describe("the symbols of a file whose language is not known yet (WB-6)", () => {
  const model = monaco.editor.createModel("x", "late");
  const made: monaco.IDisposable[] = [];
  const asked = vi.fn();
  registerQuickAccessProvider({
    prefix: "@",
    placeholder: "",
    help: "",
    provide: async (filter, token) => {
      asked(filter);
      const known = await documentSymbols(model);
      if (!known) askOnceKnown(model, token);
      return (known ?? []).map(({ name }) => ({ label: name }));
    },
    accept: () => {},
  });
  monaco.languages.register({ id: "late" });
  monaco.languages.register({ id: "other" });

  afterEach(() => {
    hideQuickInput(false);
    for (const one of made.splice(0)) one.dispose();
    asked.mockClear();
  });

  it("are asked for again once something knows it", async () => {
    quickInput.show("@fo");
    await vi.waitFor(async () => expect(await documentSymbols(model)).toBeUndefined());
    made.push(monaco.languages.registerDocumentSymbolProvider("other", symbols));
    expect(asked).toHaveBeenCalledTimes(1);
    made.push(monaco.languages.registerDocumentSymbolProvider("late", symbols));
    expect(asked.mock.calls).toEqual([["fo"], ["fo"]]);
    // And not each time that something more does.
    made.push(monaco.languages.registerDocumentSymbolProvider("late", symbols));
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("are not asked for when the list is closed by then", async () => {
    quickInput.show("@fo");
    await vi.waitFor(async () => expect(await documentSymbols(model)).toBeUndefined());
    hideQuickInput(false);
    made.push(monaco.languages.registerDocumentSymbolProvider("late", symbols));
    expect(asked).toHaveBeenCalledTimes(1);
  });
});
