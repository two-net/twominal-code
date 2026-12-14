// Starter configurations for launch.json (SRS WB-13, EXT-5): as texts that
// the editor puts in with tab stops, and as a JSON schema that completes and
// checks the file with what each debugger says about itself.

import { findNodeAtLocation, parseTree } from "jsonc-parser";
import { t } from "../../base/l10n";
import type { ConfigurationSnippet, Debugger } from "./adapters";

type Json = Record<string, unknown>;

/** A text that stands for itself in a snippet. */
const literal = (text: string) => text.replace(/[\\$}]/g, "\\$&");

/** What an app's own configuration looks like as the body of a snippet. A leading `^`: the rest is the JSON. */
function asBody(value: unknown): unknown {
  if (typeof value === "string") return `^${literal(JSON.stringify(value))}`;
  if (Array.isArray(value)) return value.map(asBody);
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, asBody(inner)])) : value;
}

/** The starter configurations of a debugger. */
export const snippetsOf = (one: Debugger): ConfigurationSnippet[] => [...(one.snippets ?? []), ...(one.configurations ?? []).map((body) => ({ label: `${one.label}: ${body.name}`, body: asBody(body) }))];

/** The text of a snippet from its body in JSON. */
export function snippetText(body: unknown, indent = ""): string {
  if (typeof body === "string") return body.startsWith("^") ? body.slice(1) : JSON.stringify(body);
  const inner = `${indent}\t`;
  const block = (open: string, parts: string[], close: string) => (parts.length ? `${open}\n${parts.map((part) => inner + part).join(",\n")}\n${indent}${close}` : open + close);
  if (Array.isArray(body)) return block("[", body.map((value) => snippetText(value, inner)), "]");
  if (body && typeof body === "object") return block("{", Object.entries(body).map(([key, value]) => `${JSON.stringify(key)}: ${snippetText(value, inner)}`), "}");
  return JSON.stringify(body) ?? "null";
}

/** Where a new configuration goes in launch.json, and what stands around it there. */
export function placeForConfiguration(text: string): { offset: number; before: string; after: string } | undefined {
  const tree = parseTree(text, [], { allowTrailingComma: true });
  const list = tree && findNodeAtLocation(tree, ["configurations"]);
  if (list?.type !== "array") return undefined;
  return { offset: list.offset + 1, before: "\n\t", after: list.children?.length ? "," : /^\s*\n/.test(text.slice(list.offset + 1)) ? "" : "\n" };
}

/** What every configuration can have. */
const COMMON: Json = {
  name: { type: "string", description: t("The name in the list of configurations.") },
  preLaunchTask: { anyOf: [{ type: "string" }, { type: "object", required: ["type"] }], description: t("A task that has to be done before debugging starts.") },
  postDebugTask: { anyOf: [{ type: "string" }, { type: "object", required: ["type"] }], description: t("A task that runs when debugging is over.") },
  debugServer: { type: "number", description: t("For authors of debuggers: the port of a debug adapter that runs already. It is used instead of starting one.") },
  internalConsoleOptions: { enum: ["neverOpen", "openOnSessionStart", "openOnFirstSessionStart"], default: "openOnFirstSessionStart", description: t("When the Debug Console opens by itself.") },
  presentation: {
    type: "object",
    description: t("Where this stands in the list of configurations, and whether it does."),
    properties: { hidden: { type: "boolean" }, group: { type: "string" }, order: { type: "number" } },
    additionalProperties: false,
  },
};

export function launchSchema(debuggers: readonly Debugger[]): Json {
  const types = debuggers.map(({ type, deprecated }) => ({ type, deprecated }));
  const perType = debuggers.flatMap(({ type, attributes }) =>
    Object.entries(attributes ?? {}).map(([request, schema]) => ({
      if: { properties: { type: { const: type }, request: { const: request } }, required: ["type", "request"] },
      then: schema,
    })),
  );
  const perDebugger = debuggers.filter(({ attributes }) => attributes).map(({ type, attributes }) => ({ if: { properties: { type: { const: type } }, required: ["type"] }, then: { properties: { request: { enum: Object.keys(attributes!) } } } }));
  return {
    type: "object",
    required: [],
    allowTrailingCommas: true,
    allowComments: true,
    default: { version: "0.2.0", configurations: [], compounds: [] },
    properties: {
      version: { type: "string", default: "0.2.0", description: t("The version of the format of this file.") },
      configurations: {
        type: "array",
        description: t("What can be started from the Run and Debug view. Suggestions offer what your debuggers can do."),
        items: {
          type: "object",
          required: ["type", "request", "name"],
          defaultSnippets: debuggers.filter(({ deprecated }) => !deprecated).flatMap(snippetsOf),
          properties: {
            ...COMMON,
            type: {
              type: "string",
              description: t("The debugger that is used."),
              anyOf: [...types.map(({ type, deprecated }) => ({ const: type, ...(deprecated ? { deprecationMessage: deprecated } : {}) })), { type: "string" }],
            },
            request: { type: "string", description: t('"launch" starts the program, "attach" connects to one that runs already.') },
          },
          allOf: [...perDebugger, ...perType],
        },
      },
      compounds: {
        type: "array",
        description: t("Groups of configurations that start together."),
        items: {
          type: "object",
          required: ["name", "configurations"],
          properties: {
            name: COMMON.name,
            presentation: COMMON.presentation,
            preLaunchTask: { type: "string", description: t("A task that has to be done before the first of the configurations starts.") },
            stopAll: { type: "boolean", default: false, description: t("Whether stopping one of them stops the others too.") },
            configurations: { type: "array", items: { anyOf: [{ type: "string" }, { type: "object", required: ["name"], properties: { name: { type: "string" }, folder: { type: "string" } } }] }, description: t("The names of the configurations to start.") },
          },
        },
      },
      inputs: {
        type: "array",
        description: t("Values that you are asked for when a configuration starts. `${input:id}` stands for one."),
        items: {
          type: "object",
          required: ["id", "type"],
          properties: { id: { type: "string" }, type: { enum: ["promptString", "pickString", "command"] }, description: { type: "string" }, default: { type: "string" }, command: { type: "string" }, password: { type: "boolean" }, options: { type: "array" } },
        },
      },
    },
  };
}
