// Between the API's messages of language models and what travels to the
// window (SRS EXT-15). Extensions make the parts of messages in many ways,
// also without the API's classes, so their shape counts.

import type * as vscode from "vscode";
import type { FileTreeData, ModelMessage, ModelPart } from "../protocol/ai";
import type { RangeData, UriLike } from "../protocol/services";
import { isUri } from "./api/basics";
import { LanguageModelDataPart, LanguageModelPromptTsxPart, LanguageModelTextPart, LanguageModelToolCallPart, LanguageModelToolResultPart } from "./api/objects";
import { fromRange } from "./convert";

type Shape = Record<string, unknown>;
const isObject = (value: unknown): value is Shape => typeof value === "object" && value !== null;

/** The text in a prompt that was made of elements (`@vscode/prompt-tsx`), which comes as a tree of them. */
export function textOfElements(value: unknown): string {
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (typeof node === "string") found.push(node);
    else if (Array.isArray(node)) node.forEach(visit);
    else if (isObject(node)) {
      if (typeof node.text === "string") found.push(`${node.lineBreakBefore && found.length ? "\n" : ""}${node.text}`);
      else visit(node.node ?? node.children);
    }
  };
  visit(value);
  return found.join("");
}

/** Undefined: nobody knows what it is. */
export function fromPart(part: unknown): ModelPart | undefined {
  if (typeof part === "string") return { type: "text", value: part };
  if (!isObject(part)) return undefined;
  const { value, callId, name, input, content, data, mimeType } = part;
  if (typeof callId === "string") {
    if (Array.isArray(content)) return { type: "result", id: callId, content: fromParts(content) };
    return typeof name === "string" ? { type: "call", id: callId, name, input: input ?? {} } : undefined;
  }
  if (data instanceof Uint8Array && typeof mimeType === "string") return { type: "data", mime: mimeType, data };
  if (typeof value === "string") return { type: "text", value };
  return value === undefined ? undefined : { type: "text", value: part instanceof LanguageModelPromptTsxPart ? textOfElements(value) : JSON.stringify(value) };
}
export const fromParts = (parts: unknown): ModelPart[] => (Array.isArray(parts) ? parts : [parts]).flatMap((part) => fromPart(part) ?? []);

export function fromMessage({ role, content, name }: vscode.LanguageModelChatMessage | vscode.LanguageModelChatRequestMessage): ModelMessage {
  return { role: Number(role), name, content: fromParts(content) };
}

export function toPart(part: ModelPart): vscode.LanguageModelTextPart | vscode.LanguageModelDataPart | vscode.LanguageModelToolCallPart | vscode.LanguageModelToolResultPart {
  switch (part.type) {
    case "text":
      return new LanguageModelTextPart(part.value);
    case "data":
      return new LanguageModelDataPart(part.data, part.mime);
    case "call":
      return new LanguageModelToolCallPart(part.id, part.name, part.input as object);
    case "result":
      return new LanguageModelToolResultPart(part.id, part.content.map(toPart));
  }
}

/** Nobody here can count the tokens of an agent's model. Four letters to one is what is usual for English. */
export const guessTokens = (parts: readonly ModelPart[]): number =>
  Math.ceil(
    parts.reduce((sum, part) => {
      if (part.type === "text") return sum + part.value.length;
      if (part.type === "data") return sum + part.data.length;
      return sum + (part.type === "call" ? JSON.stringify(part.input ?? {}).length : guessTokens(part.content) * 4);
    }, 0) / 4,
  );

export function fromPlace(value: vscode.Uri | vscode.Location | undefined): { uri: UriLike; range?: RangeData } | undefined {
  if (isUri(value)) return { uri: value };
  if (!isObject(value) || !isUri((value as Shape).uri)) return undefined;
  const { uri, range } = value as vscode.Location;
  return { uri, ...(range && { range: fromRange(range) }) };
}

export const fromFileTree = (files: readonly vscode.ChatResponseFileTree[]): FileTreeData[] => (files ?? []).map(({ name, children }) => ({ name: String(name), ...(children && { children: fromFileTree(children) }) }));
