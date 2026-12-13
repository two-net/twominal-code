import { describe, expect, it } from "vitest";
import type { Debugger } from "./adapters";
import { launchSchema, placeForConfiguration, snippetsOf, snippetText } from "./launchSnippets";

const own: Debugger = { type: "own", label: "Own", languages: [], configurations: [{ type: "own", request: "launch", name: "Launch", program: "${workspaceFolder}/a\\b", args: [], stop: true }] };
const toy: Debugger = {
  type: "toy",
  label: "Toys",
  languages: ["toy"],
  snippets: [{ label: "Toys: Launch", description: "Runs a toy", body: { type: "toy", request: "launch", name: "${2:Launch}", program: '^"\\${workspaceFolder}/${1:a.toy}"', env: {}, ports: [1, 2] } }],
  attributes: { launch: { required: ["program"], properties: { program: { type: "string" } } } },
};

describe("starter configurations", () => {
  it("become texts with tab stops", () => {
    expect(snippetText(snippetsOf(toy)[0]!.body)).toBe(
      ["{", '\t"type": "toy",', '\t"request": "launch",', '\t"name": "${2:Launch}",', '\t"program": "\\${workspaceFolder}/${1:a.toy}",', '\t"env": {},', '\t"ports": [', "\t\t1,", "\t\t2", "\t]", "}"].join("\n"),
    );
  });

  it("of the app stand for themselves: their variables are no tab stops", () => {
    const [snippet] = snippetsOf(own);
    expect(snippet!.label).toBe("Own: Launch");
    // In JSON, the one backslash is two; in a snippet, each of them is two.
    expect(snippetText(snippet!.body)).toContain('"program": "\\${workspaceFolder\\}/a\\\\\\\\b"');
    expect(snippetText(snippet!.body)).toContain('"args": [],\n\t"stop": true');
  });

  it("go first into the list of launch.json", () => {
    const put = (text: string) => {
      const place = placeForConfiguration(text);
      return place && text.slice(0, place.offset) + place.before + "{}" + place.after + text.slice(place.offset);
    };
    expect(put('{ "configurations": [] }')).toBe('{ "configurations": [\n\t{}\n] }');
    expect(put('{\n\t"configurations": [\n\t]\n}')).toBe('{\n\t"configurations": [\n\t{}\n\t]\n}');
    expect(put('{ // mine\n "configurations": [{ "a": 1 }],\n}')).toBe('{ // mine\n "configurations": [\n\t{},{ "a": 1 }],\n}');
    expect(put('{ "configurations": {} }')).toBeUndefined();
    expect(put("")).toBeUndefined();
  });
});

describe("the schema of launch.json", () => {
  it("has what each debugger says about its configurations", () => {
    const { properties } = launchSchema([own, toy, { ...toy, type: "old", deprecated: "Use toy" }]) as { properties: { configurations: { items: { defaultSnippets: { label: string }[]; properties: { type: { anyOf: object[] } }; allOf: object[] } } } };
    const { items } = properties.configurations;
    expect(items.defaultSnippets.map(({ label }) => label)).toEqual(["Own: Launch", "Toys: Launch"]);
    expect(items.properties.type.anyOf).toEqual([{ const: "own" }, { const: "toy" }, { const: "old", deprecationMessage: "Use toy" }, { type: "string" }]);
    expect(items.allOf).toContainEqual({ if: { properties: { type: { const: "toy" }, request: { const: "launch" } }, required: ["type", "request"] }, then: toy.attributes!.launch });
    expect(items.allOf).toContainEqual({ if: { properties: { type: { const: "toy" } }, required: ["type"] }, then: { properties: { request: { enum: ["launch"] } } } });
  });
});
