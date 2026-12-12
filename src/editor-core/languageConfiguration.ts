// Reads `language-configuration.json`, as VS Code documents it: comments,
// brackets, what closes by itself, indentation, folding and words.

import { parse } from "jsonc-parser";
import * as monaco from "monaco-editor";
import { ILanguageConfigurationService } from "monaco-editor/editor/common/languages/languageConfigurationRegistry";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import type { Disposable } from "../base/event";

type Json = Record<string, unknown>;
type Pair = monaco.languages.IAutoClosingPair;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const array = (value: unknown): unknown[] | undefined => (Array.isArray(value) ? value : undefined);
const isPair = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "string" && v !== "");
const compact = <T extends object>(value: T): T | undefined => {
  const kept = Object.entries(value).filter(([, v]) => v !== undefined);
  return kept.length ? (Object.fromEntries(kept) as T) : undefined;
};

/** A pattern as text, or as `{ "pattern": …, "flags": … }`. */
export function regExp(value: unknown, flags = ""): RegExp | undefined {
  const [pattern, own] = typeof value === "string" ? [value, ""] : isObject(value) && typeof value.pattern === "string" ? [value.pattern, typeof value.flags === "string" ? value.flags : ""] : [];
  if (!pattern) return undefined;
  try {
    return new RegExp(pattern, [...new Set(own + flags)].join(""));
  } catch {
    return undefined;
  }
}

function comments(value: unknown): monaco.languages.CommentRule | undefined {
  if (!isObject(value)) return undefined;
  const line = value.lineComment;
  return compact({
    lineComment: typeof line === "string" ? line : isObject(line) && typeof line.comment === "string" ? { comment: line.comment, noIndent: line.noIndent === true } : undefined,
    blockComment: isPair(value.blockComment) ? value.blockComment : undefined,
  }) as monaco.languages.CommentRule | undefined;
}

/** Pairs, as `["(", ")"]` or as `{ "open": "(", "close": ")", "notIn": ["string"] }`. */
function pairs(value: unknown): (Pair & { notIn?: string[] })[] | undefined {
  return array(value)?.flatMap((pair) => {
    if (isPair(pair)) return [{ open: pair[0], close: pair[1] }];
    if (!isObject(pair) || typeof pair.open !== "string" || typeof pair.close !== "string" || !pair.open) return [];
    const notIn = array(pair.notIn)?.filter((v): v is string => typeof v === "string");
    return [{ open: pair.open, close: pair.close, ...(notIn ? { notIn } : {}) }];
  });
}

const ACTIONS: Readonly<Record<string, monaco.languages.IndentAction>> = { none: 0, indent: 1, indentOutdent: 2, outdent: 3 };

function onEnterRules(value: unknown): monaco.languages.OnEnterRule[] | undefined {
  return array(value)?.flatMap((rule) => {
    if (!isObject(rule) || !isObject(rule.action)) return [];
    const beforeText = regExp(rule.beforeText);
    const { indent, appendText, removeText } = rule.action;
    if (!beforeText || typeof indent !== "string" || !(indent in ACTIONS)) return [];
    const action = compact({ indentAction: ACTIONS[indent], appendText: typeof appendText === "string" ? appendText : undefined, removeText: typeof removeText === "number" ? removeText : undefined })!;
    return [compact({ beforeText, afterText: regExp(rule.afterText), previousLineText: regExp(rule.previousLineText), action }) as monaco.languages.OnEnterRule];
  });
}

function indentationRules(value: unknown): monaco.languages.IndentationRule | undefined {
  if (!isObject(value)) return undefined;
  const increaseIndentPattern = regExp(value.increaseIndentPattern);
  const decreaseIndentPattern = regExp(value.decreaseIndentPattern);
  if (!increaseIndentPattern || !decreaseIndentPattern) return undefined;
  return compact({ increaseIndentPattern, decreaseIndentPattern, indentNextLinePattern: regExp(value.indentNextLinePattern), unIndentedLinePattern: regExp(value.unIndentedLinePattern) }) as monaco.languages.IndentationRule;
}

function folding(value: unknown): monaco.languages.FoldingRules | undefined {
  if (!isObject(value)) return undefined;
  const start = isObject(value.markers) ? regExp(value.markers.start) : undefined;
  const end = isObject(value.markers) ? regExp(value.markers.end) : undefined;
  return compact({ offSide: typeof value.offSide === "boolean" ? value.offSide : undefined, markers: start && end ? { start, end } : undefined });
}

export function parseLanguageConfiguration(text: string): monaco.languages.LanguageConfiguration {
  const json = parse(text, [], { allowTrailingComma: true }) as unknown;
  if (!isObject(json)) return {};
  return (
    compact({
      comments: comments(json.comments),
      brackets: array(json.brackets)?.filter(isPair),
      autoClosingPairs: pairs(json.autoClosingPairs),
      surroundingPairs: pairs(json.surroundingPairs)?.map(({ open, close }) => ({ open, close })),
      colorizedBracketPairs: array(json.colorizedBracketPairs)?.filter(isPair),
      autoCloseBefore: typeof json.autoCloseBefore === "string" ? json.autoCloseBefore : undefined,
      // Monaco looks for the word at a place in a line, which takes the "g".
      wordPattern: regExp(json.wordPattern, "g"),
      indentationRules: indentationRules(json.indentationRules),
      onEnterRules: onEnterRules(json.onEnterRules),
      folding: folding(json.folding),
    }) ?? {}
  );
}

/** Above Monaco's own, which have 100. What an extension's program sets comes above these. */
export const FILE_PRIORITY = 200;
export const PROGRAM_PRIORITY = 300;

export function setLanguageConfiguration(id: string, configuration: monaco.languages.LanguageConfiguration, priority: number): Disposable {
  return StandaloneServices.get(ILanguageConfigurationService).register(id, configuration, priority);
}
