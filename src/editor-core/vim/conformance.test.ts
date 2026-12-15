// @vitest-environment happy-dom
// Monaco asks the browser for its name: in WebKit it does more for the clipboard than this DOM can.
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Runs the engine's own tests on our adapter and a real Monaco editor.
import { afterAll, beforeAll, describe, test, vi } from "vitest";
import { isMac } from "../../base/os";

vi.mock("../../base/os", () => ({ isMac: vi.fn(() => false) }));

const { monaco } = await import("../monaco");
const { VimAdapter } = await import("./adapter");
const { Vim } = await import("./engine");
const { openEditor } = await import("./testEditor");
// @ts-expect-error: plain JavaScript, without types
const { vimTests } = await import("@replit/codemirror-vim-core/test/vim_test.js");

/** Tests that cannot pass here, by name, with the reason. */
const MONACO_LINE = "Monaco leaves one more line free below the cursor when it scrolls to it";
const SKIPPED: Record<string, string> = {
  "vim_=": "only a formatter or the language's indentation rules change the indentation, and this language has none",
  vim_dat_noop: "Vim does take the tag when the cursor is on it",
  vim_page_motions: "a page keeps two lines of the last one, as in Vim; tested in adapter.test.ts",
  vim_HML: MONACO_LINE,
  "vim_zb==z-": MONACO_LINE,
  vim_scrollMotion: MONACO_LINE,
};

const ground = document.createElement("div");
ground.id = "testground";

// The tests call it without `new`, and read what the engine does off it.
const CodeMirror = Object.assign(openEditor, VimAdapter, {
  Vim,
  version: "6",
  defineMode: (id: string) => monaco.languages.register({ id }),
});
Object.defineProperty(CodeMirror, "isMac", { set: (value: boolean) => void vi.mocked(isMac).mockReturnValue(value) });

beforeAll(() => document.body.append(ground));
afterAll(() => ground.remove());

// Its tests are for the modes, for counts and motions, for operators and text
// objects, for registers, marks and macros, and for `:` with ranges.
describe("what the engine says of itself (VIM-2, VIM-3, VIM-4, VIM-5, VIM-6)", () => {
  vimTests(CodeMirror, (name: string, run: () => Promise<void>) => {
    const skip = name in SKIPPED;
    (skip ? test.skip : test)(skip ? `${name}: ${SKIPPED[name]}` : name, run);
  });
});
