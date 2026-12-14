// The texts of the interface, as they are in the source (SRS ACC-5): those
// that can be translated, and those that were forgotten. For `npm run l10n`
// and for src/translated.node.test.ts.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAst } from "rolldown/parseAst";

const root = join(import.meta.dirname, "../..");
const read = (folder, kind) =>
  readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => kind.test(name))
    .sort()
    .map((name) => ({ name: `${folder}/${name}`, source: readFileSync(join(root, folder, name), "utf8") }));

/** What runs in the window, without its tests. */
export const pageFiles = () => read("src", /\.tsx?$/).filter(({ name }) => !/\.test\.tsx?$|\.node\.ts$|\.d\.ts$|\/testing\/|^src\/(perf|extension-host\/node|agent-host\/testing)\//.test(name) || /^src\/workbench\/testing\/[^/]*(?<!\.test)\.tsx?$/.test(name));
/** The Rust side, without its tests, which are at the end of each file. */
export const nativeFiles = () => read("src-tauri/src", /\.rs$/).map(({ name, source }) => ({ name, source: source.split(/^#\[cfg\(test\)\]\n(?:pub )?mod /m)[0] }));

// ---- What looks like a text for people ----

/** Attributes, fields and functions whose text is shown, even if it is one small word. */
const SHOWN_ATTRIBUTES = /^(title|label|placeholder|alt|empty|aria-(label|description|roledescription|valuetext)|[a-z]+(Label|Title|Text))$/;
const SHOWN_FIELDS = /^(title|label|labels|description|detail|placeholder|prompt|tooltip|category|separator|enumDescriptions|enumLabels|deprecated|hover|aria|ariaLabel|spoken|noun|verb|heading|advice|empty|hint|question|originalAriaLabel|modifiedAriaLabel|okLabel|cancelLabel|buttonLabel|validationMessage|filterName)$/;
/** Attributes and fields that are for programs, whatever is in them. */
const HIDDEN_ATTRIBUTES = /^(class|id|key|role|type|style|href|src|rel|name|command|icon|for|form|d|viewBox|dir|lang|target|menu|shown|data-.*|aria-(?!label|description|roledescription|valuetext).*|on[A-Z].*)$/;
const HIDDEN_FIELDS = /^(id|key|command|when|kind|type|icon|class|className|cssClass|cssText|fontFamily|selector|scheme|mime|precondition|contextKey|pattern|regexp|language|languages|easing|font|transition|animation|transform|viewId|container|program|glyphMarginClassName|inlineClassName|from|group|model|event|url|uri|href|code|inputSchema|default|enum|about|item|\$schema|\$id|\$ref|const)$/;
/** Functions whose texts nobody reads but programs, or those who read a log. */
const FOR_PROGRAMS = /(^|\.)(querySelector(All)?|closest|matches|getElementById|(get|set|remove|has|toggle)Attribute|setProperty|getPropertyValue|createElement(NS)?|(add|remove)EventListener|includes|startsWith|endsWith|indexOf|lastIndexOf|split|replace(All)?|match(All)?|test|exec|localeCompare|registerProxyDocument|createContextKey|rowKind|executeCommand|keybindingLabel|invoke|listen|emit|RegExp|CustomEvent|Event|fetch|has|contextMenu|menuItems|supports|getItem|setItem|removeItem|matchMedia|createDecorationsCollection|stylesheet|field|classList\.\w+)$/;
const LOGS = /(^|[.\w])(log|Log|logger|console|trace|extension|contributor)(\(\))?\.(trace|debug|info|log|warn|error|appendLine|append|write)$|(^|\.)log$|^log[A-Z]\w*$|\.(appendLine|trace)$|^(output|getOutputChannel)$/;
const TRANSLATED = /^(t|tIn|plural|tParts)$/;
const KEYS = /^(Enter|Escape|Tab|Home|End|PageUp|PageDown|Backspace|Delete|Insert|Space|Shift|Meta|Control|Ctrl|Cmd|Alt|Option|Win|Arrow(Up|Down|Left|Right)|Up|Down|Left|Right|Dead|Unidentified|ContextMenu|CapsLock|Process)$/;

/** Names are the same in every language. */
const NAMES = /^(UTF-\S+( with BOM| [LB]E)?|LF|CRLF|Cmd|Ctrl|Esc|Del|Ins|Git|GitHub|npm|Node\.js|Vim|VS Code|VSCodium|Twominal( Code)?|Linux|Windows|macOS|Markdown|JSON( with Comments)?|Dart|Go|Menlo|Monaco|Consolas|Claude|Gemini|Grok)$/;

const bare = (text) => text.replace(/\$\([a-z0-9~-]+\)/g, " ").replace(/\{\d+\}/g, " ");
/** In a place where it is shown: anything with a word in it that is no name of a program's thing. */
const isWord = (text) => /\p{L}{2}/u.test(bare(text)) && !NAMES.test(text) && !/^[a-z]+(?:[-.:_/][\w-]+)+$|^[a-z]+[A-Z]\w*$|^https?:/.test(bare(text).trim());
/** Anywhere else: words with spaces between them, or one that begins like a title. */
function isProse(text) {
  if (!/\p{L}{2}/u.test(bare(text)) || KEYS.test(text) || NAMES.test(text)) return false;
  // A category of settings and the one in it.
  if (text.includes(" › ")) return text.split(" › ").some(isWord);
  // A value is a word as well.
  const words = text.replace(/\$\([a-z0-9~-]+\)/g, " ").replace(/\{\d+\}/g, "Xx").replace(/^[\s•·–—,]+|[\s•·–—,]+$/g, "");
  // Names of CSS classes, one after the other.
  const tokens = words.split(/\s+/);
  if (tokens.every((token) => /^([a-z][\w-]*|Xx)$/.test(token)) && tokens.filter((token) => token.includes("-")).length * 2 >= tokens.length) return false;
  // Selectors, styles, types and the like have signs that sentences do not.
  if (/[{};<>=\\^|]|::|\w\(\)|^[.#[@/:]|^--?\w|^\S+\/\S+$|^[\w-]+:\s*\d|px\b|^[a-z-]+\(/.test(words) && !/[.!?…]$/.test(words)) return false;
  return (/^\p{Lu}\p{Ll}+(?:-\p{Ll}+)*(?:…|\.\.\.|[.!?])?$/u.test(words) && !/^\{\d+\}-/.test(text)) || /\p{L}{2,}[,:;)%”"’']* ["“‘'(]?\p{L}+/u.test(words);
}

// ---- The source of the page ----

const codeOf = (source, node) => source.slice(node.start, node.end);
const nameOf = (node) => (node?.type === "JSXNamespacedName" ? `${node.namespace.name}:${node.name.name}` : (node?.name ?? node?.value));
/** The text of a literal or of a template with its places: `a ${b}` is "a {0}". */
export function textOf(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral") return node.quasis.map(({ value }, i) => value.cooked + (i < node.expressions.length ? `{${i}}` : "")).join("");
  if (node?.type === "JSXText") return node.value.replace(/\s*\n\s*/g, " ").trim();
  return undefined;
}

/**
 * Goes through a file. `texts`: what can be translated, as
 * `{ text, kind, one?, context?, line }`. `problems`: calls that nobody can
 * collect or fill. `forgotten`: what is shown and is no such call, with its
 * node and those around it.
 */
export function look({ name, source }) {
  const texts = [];
  const problems = [];
  const forgotten = [];
  const line = (node) => source.slice(0, node.start).split("\n").length;
  const tree = parseAst(source, { lang: name.endsWith("x") ? "tsx" : "ts" });

  const call = (node) => {
    const fn = node.callee.name;
    const [first, second, third] = node.arguments;
    const literal = (argument) => (argument?.type === "Literal" && typeof argument.value === "string" ? argument.value : undefined);
    const bad = (what) => problems.push({ line: line(node), what: `${what}: ${codeOf(source, node).slice(0, 120)}` });
    const [text, given, also] = fn === "tIn" ? [literal(second), node.arguments.length - 2, []] : fn === "plural" ? [literal(third), node.arguments.length - 2, [literal(second)]] : [literal(first), node.arguments.length - 1, []];
    if (text === undefined || also.includes(undefined) || (fn === "tIn" && literal(first) === undefined)) return bad("a text has to be written out");
    if (node.arguments.some(({ type }) => type === "SpreadElement")) return bad("the values have to be written out");
    const places = new Set([text, ...also].flatMap((one) => [...one.matchAll(/\{(\d+)\}/g)].map(([, at]) => Number(at))));
    for (const at of places) if (at >= given) bad(`there is no value for {${at}}`);
    for (let at = fn === "plural" ? 1 : 0; at < given; at++) if (!places.has(at)) bad(`no place for the value ${at}`);
    texts.push({ text, kind: fn, line: line(node), ...(fn === "plural" && { one: also[0] }), ...(fn === "tIn" && { context: literal(first) }) });
  };

  /** Whether the text at the end of `path` is for people. */
  const isShown = (text, path) => {
    const node = path.at(-1);
    if (node.type === "JSXText") return /\p{L}{2}/u.test(text);
    let shown;
    let isSource = false;
    for (let i = path.length - 2; i >= 0; i--) {
      const at = path[i];
      const inner = path[i + 1];
      switch (at.type) {
        case "BinaryExpression":
          if (!/^([=!]==?|in|instanceof)$/.test(at.operator)) break;
          // The answer to a question is the label of a button, in the user's language. These come from the system.
          return /^answer(\.label)?$/.test(codeOf(source, at.left)) && /^\p{Lu}/u.test(text) && !/^(Ok|Yes|No|Cancel)$/.test(text);
        case "SwitchCase":
          if (at.test === inner) return false;
          return shown ?? isProse(text);
        case "MemberExpression":
          if (at.computed && at.property === inner) return false;
          break;
        case "ConditionalExpression":
        case "IfStatement":
          if (at.test === inner) return false;
          break;
        case "TaggedTemplateExpression":
        case "TSEnumMember":
          return false;
        case "Property":
          if (at.key === inner) return false;
          if (shown === undefined && !at.computed) {
            const field = String(nameOf(at.key));
            // Who says it, if it is in a message.
            if (field === "source") {
              isSource = true;
              break;
            }
            if (HIDDEN_FIELDS.test(field)) return false;
            // "Go" is a language as well, but not here.
            if (SHOWN_FIELDS.test(field)) return isWord(text) || (field === "category" && text === "Go");
          }
          shown ??= isProse(text);
          break;
        case "JSXAttribute": {
          const attribute = String(nameOf(at.name));
          if (HIDDEN_ATTRIBUTES.test(attribute)) return false;
          return SHOWN_ATTRIBUTES.test(attribute) ? isWord(text) : isProse(text);
        }
        case "NewExpression":
        case "CallExpression": {
          if (at.callee === inner) break;
          const callee = codeOf(source, at.callee).replace(/\s+/g, "").replace(/<[^>]*>$/, "");
          if (isSource) return callee.startsWith("notifications.") && isWord(text);
          if (FOR_PROGRAMS.test(callee) || LOGS.test(callee)) return false;
          // What it is about, so that the next of it takes its place.
          if (callee === "useAnnounced" && at.arguments[1] === inner) return false;
          break;
        }
        case "ArrowFunctionExpression":
        case "FunctionExpression":
        case "FunctionDeclaration":
          // What is around a function says nothing about what is in it.
          if (at.body !== inner || at.body.type === "BlockStatement") return !isSource && (shown ?? isProse(text));
      }
    }
    return !isSource && (shown ?? isProse(text));
  };

  const visit = (node, path) => {
    if (!node || typeof node.type !== "string") return;
    if (/^(Import|ExportAll)/.test(node.type) || (/^TS/.test(node.type) && !/^TS(AsExpression|SatisfiesExpression|NonNullExpression|EnumDeclaration|EnumBody|EnumMember)$/.test(node.type))) return;
    const here = [...path, node];
    if (node.type === "CallExpression" && TRANSLATED.test(node.callee.name ?? "")) {
      call(node);
      // The values can have texts of their own.
      node.arguments.filter((argument) => textOf(argument) === undefined).forEach((argument) => visit(argument, here));
      return;
    }
    const text = textOf(node);
    if (text !== undefined && isShown(text, here)) forgotten.push({ text, node, path, line: line(node) });
    for (const [key, value] of Object.entries(node)) {
      if (key === "typeAnnotation" || key === "typeArguments" || key === "returnType") continue;
      if (Array.isArray(value)) value.forEach((one) => visit(one, here));
      else if (value && typeof value === "object") visit(value, here);
    }
  };
  visit(tree, []);
  return { texts, problems, forgotten };
}

// ---- The source of the Rust side ----

const unescape = (text) => JSON.parse(`"${text.replace(/\\\n\s*/g, "").replace(/\n/g, "\\n").replace(/\\'/g, "'")}"`);

/** What `t!` is called with. */
export function lookNative({ source }) {
  const texts = [];
  const problems = [];
  const line = (at) => source.slice(0, at).split("\n").length;
  const code = source.replace(/^\s*\/\/.*$/gm, (comment) => " ".repeat(comment.length));
  for (const { 0: whole, 1: text, index } of code.matchAll(/\bt!\(\s*(?:"((?:[^"\\]|\\[\s\S])*)")?/g)) {
    if (text === undefined) problems.push({ line: line(index), what: `a text has to be written out: ${whole}` });
    else texts.push({ text: unescape(text), kind: "t", line: line(index) });
  }
  return { texts, problems };
}

// ---- All of them ----

/** By its key in a language file: the English text, and where it is. */
export function collect() {
  const found = new Map();
  const add = (name, texts) => {
    for (const { text, kind, one, context, line } of texts) {
      const key = context ? `${text}/${context}` : text;
      const known = found.get(key) ?? found.set(key, { text, one, plural: false, places: [] }).get(key);
      known.plural ||= kind === "plural";
      known.one ??= one;
      known.places.push(`${name}:${line}`);
    }
  };
  for (const file of pageFiles()) add(file.name, look(file).texts);
  for (const file of nativeFiles()) add(file.name, lookNative(file).texts);
  return found;
}
