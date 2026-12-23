// Decorations of extensions in editors (SRS EXT-6). Monaco decorates with
// CSS classes, so each type of decoration becomes classes of its own here:
// behind the text, in the text, before and after it, and beside the lines.

import { effect } from "@preact/signals";
import { monaco } from "../../../editor-core/monaco";
import type { DecorationData, DecorationTypeData, MarkdownData, UriLike } from "../../../extension-host/protocol/services";
import type { ColorTheme } from "../../themes/colorTheme";
import { activeColors, activeTheme } from "../../themes/themeService";
import { picture } from "../../ui/pictures";
import { monacoRange } from "./documents";

type Look = Record<string, unknown>;
const isLook = (value: unknown): value is Look => typeof value === "object" && value !== null && !Array.isArray(value);
const isUri = (value: unknown): value is UriLike => isLook(value) && typeof value.scheme === "string" && typeof value.path === "string";

/** Behind the text. Also the parts of "border" and "outline". */
const BEHIND = ["backgroundColor", "border", "borderColor", "borderRadius", "borderSpacing", "borderStyle", "borderWidth", "outline", "outlineColor", "outlineStyle", "outlineWidth"];
/** Of the text. */
const INSIDE = ["color", "cursor", "fontStyle", "fontWeight", "letterSpacing", "opacity", "textDecoration"];
/** Of what comes before or after it. */
const ATTACHED = ["backgroundColor", "border", "borderColor", "color", "fontStyle", "fontWeight", "height", "margin", "textDecoration", "verticalAlign", "width"];

/** A line whose colour the theme does not have is not to be seen, as in VS Code. Without one it would have the text's. */
const OF_LINES = ["borderColor", "outlineColor"];

const property = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** A value for CSS. Some extensions put more than one property in it on purpose; it stays in its rule all the same. */
function cssValue(value: unknown, colors: Readonly<Record<string, string>>): string | undefined {
  const text = isLook(value) ? (typeof value.id === "string" ? colors[value.id] : undefined) : typeof value === "string" || typeof value === "number" ? String(value) : undefined;
  return text && !/[{}]|\/\*/.test(text) ? text : undefined;
}

const cssText = (text: string) => `"${text.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\A ").replace(/[<\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;

/** The address that a picture has in the page, once it is read. */
const pictureOf = (uri: unknown): string | undefined => (isUri(uri) ? (picture(uri.scheme === "file" ? uri.fsPath : monaco.Uri.from(uri).toString(true)).value) : undefined);
const url = (address: string) => `url("${address.replace(/["\\\n]/g, encodeURIComponent)}")`;

type Part = "behind" | "inside" | "before" | "after" | "gutter";

function declarations(part: Part, look: Look, colors: Readonly<Record<string, string>>): string {
  const valueOf = (name: string, value: unknown) => cssValue(value, colors) ?? (OF_LINES.includes(name) && isLook(value) ? "transparent" : undefined);
  const all = (names: readonly string[], from: Look) => names.flatMap((name) => ((value) => (value === undefined ? [] : [`${property(name)}: ${value};`]))(valueOf(name, from[name])));
  if (part === "behind") return [...(look.border !== undefined || look.borderStyle !== undefined ? ["box-sizing: border-box;"] : []), ...all(BEHIND, look)].join(" ");
  if (part === "inside") return all(INSIDE, look).join(" ");
  if (part === "gutter") {
    const address = pictureOf(look.gutterIconPath);
    const size = cssValue(look.gutterIconSize, colors) ?? "contain";
    return address ? `background: ${url(address)} center center no-repeat; background-size: ${size};` : "";
  }
  const own = look[part];
  if (!isLook(own)) return "";
  const address = pictureOf(own.contentIconPath);
  const content = typeof own.contentText === "string" ? cssText(own.contentText) : address ? url(address) : undefined;
  if (content === undefined && own.contentIconPath === undefined && !all(ATTACHED, own).length) return "";
  // With a size, it has to be a box.
  const box = own.width !== undefined || own.height !== undefined ? ["display: inline-block;"] : [];
  return [`content: ${content ?? '""'};`, ...box, ...all(ATTACHED, own)].join(" ");
}

const PARTS: readonly Part[] = ["behind", "inside", "before", "after", "gutter"];
const suffix = (part: Part) => (part === "before" || part === "after" ? `::${part}` : "");

/** The rules for a look, and which of its parts there are. Values for light and dark themes come last, so they count. */
export function decorationCss(name: string, look: Look, { type, colors }: Pick<ColorTheme, "colors" | "type">): { css: string; parts: Part[] } {
  const themed = look[type === "light" || type === "hcLight" ? "light" : "dark"];
  const merged: Look = { ...look, ...(isLook(themed) ? themed : {}) };
  for (const key of ["before", "after"]) if (isLook(themed) && isLook(themed[key]) && isLook(look[key])) merged[key] = { ...look[key], ...themed[key] };
  const rules = PARTS.flatMap((part) => {
    const body = declarations(part, merged, colors);
    return body ? [{ part, css: `.monaco-editor .${name}-${part}${suffix(part)} { ${body} }` }] : [];
  });
  return { css: rules.map(({ css }) => css).join("\n"), parts: rules.map(({ part }) => part) };
}

interface Sheet {
  readonly name: string;
  readonly look: Look;
  parts: Part[];
  dispose(): void;
}

let count = 0;

/** A look in the page, for the theme in use. */
function addSheet(look: Look, onParts: () => void): Sheet {
  const name = `ext-decoration-${++count}`;
  const style = document.createElement("style");
  document.head.append(style);
  const sheet: Sheet = { name, look, parts: [], dispose: () => undefined };
  let first = true;
  // Again with another theme, and when a picture has been read.
  const stop = effect(() => {
    const { css, parts } = decorationCss(name, look, { type: activeTheme.value.type, colors: activeColors.value });
    style.textContent = css;
    const other = parts.join() !== sheet.parts.join();
    sheet.parts = parts;
    if (other && !first) queueMicrotask(onParts);
    first = false;
  });
  sheet.dispose = () => {
    stop();
    style.remove();
  };
  return sheet;
}

const CLASS_OF: Record<Part, keyof monaco.editor.IModelDecorationOptions> = { behind: "className", inside: "inlineClassName", before: "beforeContentClassName", after: "afterContentClassName", gutter: "glyphMarginClassName" };

export const markdownOf = ({ value, isTrusted, supportHtml, supportThemeIcons, baseUri }: MarkdownData): monaco.IMarkdownString =>
  ({ value, isTrusted: typeof isTrusted === "object" ? { enabledCommands: isTrusted.enabledCommands } : isTrusted, supportHtml, supportThemeIcons, baseUri }) as monaco.IMarkdownString;

/** Colour and place of the mark beside the scrollbar. */
function ruler(look: Look): Partial<monaco.editor.IModelDecorationOptions> {
  const color = look.overviewRulerColor;
  if (!color) return {};
  return { overviewRuler: { color: isLook(color) ? { id: String(color.id) } : String(color), position: (look.overviewRulerLane as monaco.editor.OverviewRulerLane | undefined) ?? monaco.editor.OverviewRulerLane.Center } };
}

interface Type {
  sheet: Sheet;
  options: Look;
  /** Looks that single decorations add, by what they say. */
  own: Map<string, Sheet>;
}
interface Shown {
  editor: monaco.editor.ICodeEditor;
  collection: monaco.editor.IEditorDecorationsCollection;
  list: DecorationData[];
  type: Type;
}

export class Decorations {
  private readonly types = new Map<string, Type>();
  /** By editor and type. */
  private readonly shown = new Map<string, Shown>();

  addType(key: string, options: DecorationTypeData): void {
    const type: Type = { options, own: new Map(), sheet: addSheet(options, () => this.refresh(type)) };
    this.types.set(key, type);
  }

  removeType(key: string): void {
    const type = this.types.get(key);
    if (!type) return;
    this.types.delete(key);
    for (const [at, shown] of this.shown) {
      if (shown.type !== type) continue;
      shown.collection.clear();
      this.shown.delete(at);
    }
    for (const sheet of [type.sheet, ...type.own.values()]) sheet.dispose();
  }

  private refresh(type: Type): void {
    for (const shown of this.shown.values()) if (shown.type === type) this.draw(shown);
  }

  set(id: string, editor: monaco.editor.ICodeEditor, key: string, list: DecorationData[]): void {
    const type = this.types.get(key);
    if (!type) return;
    const at = `${id}\n${key}`;
    let shown = this.shown.get(at);
    if (!shown) this.shown.set(at, (shown = { editor, type, list, collection: editor.createDecorationsCollection() }));
    shown.list = list;
    this.draw(shown);
    // Looks that nothing has any more: the line of the cursor, say, gets a new one each time.
    const used = new Set([...this.shown.values()].filter((one) => one.type === type).flatMap((one) => one.list.flatMap(({ options }) => (options ? [JSON.stringify(options)] : []))));
    for (const [look, sheet] of type.own) {
      if (used.has(look)) continue;
      sheet.dispose();
      type.own.delete(look);
    }
  }

  private draw({ collection, list, type }: Shown): void {
    const { isWholeLine, rangeBehavior } = type.options;
    const base: monaco.editor.IModelDecorationOptions = {
      isWholeLine: !!isWholeLine,
      // The numbers are the same as in the API.
      stickiness: (rangeBehavior as monaco.editor.TrackedRangeStickiness | undefined) ?? monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges,
      ...ruler({ ...type.options, ...this.themed(type.options) }),
      showIfCollapsed: true,
    };
    collection.set(
      list.map(({ range, hover, options }) => {
        const classes: Partial<Record<string, string>> = {};
        for (const sheet of [type.sheet, ...(options ? [this.ownSheet(type, options)] : [])]) {
          for (const part of sheet.parts) classes[CLASS_OF[part]] = [classes[CLASS_OF[part]], `${sheet.name}-${part}`].filter(Boolean).join(" ");
        }
        return { range: monacoRange(range), options: { ...base, ...classes, hoverMessage: hover?.map(markdownOf) } };
      }),
    );
  }

  private themed(look: Look): Look {
    const { type } = activeTheme.peek();
    const own = look[type === "light" || type === "hcLight" ? "light" : "dark"];
    return isLook(own) ? own : {};
  }

  private ownSheet(type: Type, options: Look): Sheet {
    const key = JSON.stringify(options);
    let sheet = type.own.get(key);
    if (!sheet) type.own.set(key, (sheet = addSheet(options, () => this.refresh(type))));
    return sheet;
  }

  /** The editor shows something else now, so its decorations are gone. */
  forget(id: string): void {
    for (const [at, shown] of this.shown) {
      if (!at.startsWith(`${id}\n`)) continue;
      shown.collection.clear();
      this.shown.delete(at);
    }
  }

  dispose(): void {
    for (const key of [...this.types.keys()]) this.removeType(key);
  }
}
