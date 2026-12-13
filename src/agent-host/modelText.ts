// What an agent is told that an extension asks as a language model
// (SRS EXT-15). A model is given messages; an agent is given one prompt, in
// which they are written down.

import type { ContentPart } from "./protocol/types";

export type ModelPiece =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string }
  /** The model wanted a tool to be used. */
  | { type: "call"; id: string; name: string; input: unknown }
  /** What the tool answered. */
  | { type: "result"; id: string; parts: ModelPiece[] };

export interface ModelMessage {
  from: "user" | "model";
  name?: string;
  parts: ModelPiece[];
}
export interface ModelTool {
  name: string;
  description: string;
  schema?: object;
}
export interface ModelQuestion {
  messages: ModelMessage[];
  tools: ModelTool[];
  /** It has to use one of them. */
  mustUseTool?: boolean;
}

/** The tools of whoever asks. */
export const REQUEST_SERVER = "twominal-request";

const RULES = [
  "A program asks you for an answer, as it would ask a language model. Your answer goes to that program as it is: give what is asked for and nothing else, without a greeting and without remarks about this.",
  "Do not change files, and do not run commands: both are refused here. You may read files of the workspace if the question needs it.",
].join("\n");

const toolRules = ({ tools, mustUseTool }: ModelQuestion): string =>
  `The program has tools of its own for you, in the tool server ${REQUEST_SERVER}: ${tools.map(({ name }) => name).join(", ")}. ${mustUseTool ? "Use at least one of them before you answer." : "Use them where they help."} Where the program speaks of tools, it means these.`;

function piecesOf(parts: readonly ModelPiece[], pictures: boolean): ContentPart[] {
  return parts.flatMap((part): ContentPart[] => {
    switch (part.type) {
      case "text":
        return [part];
      case "image":
        return [pictures ? part : { type: "text", text: "[A picture, which you cannot be shown.]" }];
      case "call":
        return [{ type: "text", text: `\n[You used the tool ${part.name} with ${JSON.stringify(part.input ?? {})}]\n` }];
      case "result":
        return [{ type: "text", text: "\n[The tool answered:]\n" }, ...piecesOf(part.parts, pictures), { type: "text", text: "\n[End of what the tool answered]\n" }];
    }
  });
}

/** Neighbouring texts are one. */
function joined(parts: readonly ContentPart[]): ContentPart[] {
  const all: ContentPart[] = [];
  for (const part of parts) {
    const last = all.at(-1);
    if (part.type === "text" && last?.type === "text") all[all.length - 1] = { type: "text", text: last.text + part.text };
    else all.push(part);
  }
  return all;
}

export function promptOf(question: ModelQuestion, pictures: boolean): ContentPart[] {
  const { messages, tools } = question;
  const text = (value: string): ContentPart => ({ type: "text", text: value });
  const rules = tools.length ? `${RULES}\n${toolRules(question)}` : RULES;
  // One question needs no account of who said what.
  if (messages.length === 1) return joined([text(`${rules}\n\nThe question:\n\n`), ...piecesOf(messages[0].parts, pictures)]);
  const told = messages.flatMap(({ from, name, parts }) => [text(`<message from="${from === "user" ? "program" : "you"}"${name ? ` name=${JSON.stringify(name)}` : ""}>\n`), ...piecesOf(parts, pictures), text("\n</message>\n")]);
  return joined([text(`${rules}\n\nThe conversation so far, the oldest message first:\n\n`), ...told, text("\nGive the next answer.")]);
}

/** The results that a question brings for calls of before, and what else is said after the first of them. */
export function resultsIn({ messages }: ModelQuestion): { results: Map<string, ModelPiece[]>; more: ModelPiece[] } {
  const results = new Map<string, ModelPiece[]>();
  // Those since the model spoke last: the others were answered already.
  const since = messages.slice(messages.findLastIndex(({ from }) => from === "model") + 1);
  const more: ModelPiece[] = [];
  for (const part of since.flatMap(({ parts }) => parts)) {
    if (part.type === "result") results.set(part.id, part.parts);
    else if (results.size) more.push(part);
  }
  return { results, more };
}
