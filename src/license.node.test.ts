// Under which license Twominal Code is (SRS Q5, #24): the MIT License, in
// each place in which someone looks for it. The name and the mark are not
// under it (branding/README.md).

import { describe, expect, it } from "vitest";
import { native, textOf } from "./sources.node";

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:`;

type Config = { bundle: { license?: string; licenseFile?: string; resources: Record<string, string> } };
const config = JSON.parse(textOf("src-tauri/tauri.conf.json")) as Config;

describe("the license", () => {
  it("is the MIT License, with the copyright of the app", () => {
    const license = textOf("LICENSE");
    // Word for word, so that GitHub and others know it.
    expect(license.startsWith("MIT License\n\nCopyright (c) 2026 Two\n\n")).toBe(true);
    expect(license).toContain(MIT);
    expect(textOf("src-tauri/tauri.conf.json")).toContain('"copyright": "© 2026 Two"');
  });

  it("is named in one place, which the installers and About take it from", () => {
    expect(textOf("src-tauri/Cargo.toml")).toMatch(/^license = "MIT"$/m);
    expect((JSON.parse(textOf("package.json")) as { license: string }).license).toBe("MIT");
    // Tauri takes Cargo's. A page to agree to would only be in the way.
    expect([config.bundle.license, config.bundle.licenseFile]).toEqual([undefined, undefined]);
    expect(native.find(({ name }) => name === "menu.rs")!.text).toMatch(/const LICENSE: &str = env!\("CARGO_PKG_LICENSE"\);[\s\S]*license: Some\(LICENSE\.into\(\)\),\s+credits: Some\(t!\("Released under the \{0\} License\.", LICENSE\)\)/);
  });

  it("is in the installed app, with the notices of what the app includes", () => {
    expect(config.bundle.resources).toMatchObject({ "../LICENSE": "LICENSE", "../THIRD_PARTY_NOTICES.md": "THIRD_PARTY_NOTICES.md" });
  });

  it("is in the documents, which keep the name and the mark out of it", () => {
    const readme = textOf("README.md").split(/^## License$/m)[1]?.split(/^## /m)[0] ?? "";
    expect(readme).toContain("[MIT License](LICENSE)");
    expect(readme).toMatch(/does not cover the name \*\*Twominal Code\*\* or its `»_` mark/);
    expect(textOf("branding/README.md")).toMatch(/## Using the name and the mark\n\nThe code is under the \[MIT License\]\(\.\.\/LICENSE\)\. The name \*\*Twominal Code\*\* and the `»_` mark are not/);
    expect(textOf("SRS.md")).toMatch(/^\| Q5 \| .* \*\*Answered:\*\* open source, under the MIT License \(\[#24\]/m);
  });
});
