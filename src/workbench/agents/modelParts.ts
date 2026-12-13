// Between what extensions say about models and tools (extension-host/protocol/ai.ts)
// and how the agent host has it, where pictures are text as agents take them.

import type { ModelPiece, ModelQuestion } from "../../agent-host/modelText";
import type { ToolAnswer } from "../../agent-host/ownServer";
import { USER, type ModelPart, type ModelRequest } from "../../extension-host/protocol/ai";
import type { Token } from "../../extension-host/protocol/rpc";

export function base64Of(bytes: Uint8Array): string {
  let text = "";
  // All at once is more than a call takes.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

const isText = (mime: string) => /^text\/|[/+](json|xml|yaml|javascript)$/i.test(mime);

/** Models take texts and pictures. */
function shown({ mime, data }: ModelPart & { type: "data" }): Extract<ModelPiece, { type: "text" | "image" }> {
  if (/^image\/(png|jpe?g|gif|webp)$/i.test(mime)) return { type: "image", mimeType: mime, data: base64Of(data) };
  return { type: "text", text: isText(mime) ? new TextDecoder().decode(data) : `[${data.length} bytes of ${mime}]` };
}

export function pieceOf(part: ModelPart): ModelPiece {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.value };
    case "data":
      return shown(part);
    case "call":
      return part;
    case "result":
      return { type: "result", id: part.id, parts: part.content.map(pieceOf) };
  }
}

export const questionOf = ({ messages, tools = [], mustUseTool }: ModelRequest): ModelQuestion => ({
  messages: messages.map(({ role, name, content }) => ({ from: role === USER ? "user" : "model", ...(name ? { name } : {}), parts: content.map(pieceOf) })),
  tools: tools.map(({ name, description, schema }) => ({ name, description, ...(schema ? { schema } : {}) })),
  ...(mustUseTool ? { mustUseTool } : {}),
});

/** What a model says, for the extension that asked. Agents give it no pictures. */
export const partOfPiece = (piece: ModelPiece): ModelPart[] => (piece.type === "text" ? [{ type: "text", value: piece.text }] : piece.type === "call" ? [piece] : []);

/** What a tool answered, for an agent. */
export const answerOf = (parts: readonly ModelPart[]): ToolAnswer => parts.map(pieceOf).flatMap((piece): ToolAnswer => (piece.type === "text" || piece.type === "image" ? [piece] : piece.type === "result" ? piece.parts.flatMap((one) => (one.type === "text" || one.type === "image" ? [one] : [])) : []));

/** The same in the words of the other side. */
export function tokenOf(signal: AbortSignal): Token {
  return {
    get isCancellationRequested() {
      return signal.aborted;
    },
    onCancellationRequested: (listener) => {
      if (signal.aborted) queueMicrotask(listener);
      else signal.addEventListener("abort", listener, { once: true });
      return { dispose: () => signal.removeEventListener("abort", listener) };
    },
  };
}
export function signalOf(token: Token | undefined): AbortSignal {
  const controller = new AbortController();
  if (token?.isCancellationRequested) controller.abort();
  token?.onCancellationRequested(() => controller.abort());
  return controller.signal;
}
