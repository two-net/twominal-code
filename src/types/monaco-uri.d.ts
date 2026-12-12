// Monaco's address class, which the window and the extension host share.
// Apart from the other internals, for the host has no page.

declare module "monaco-editor/base/common/uri" {
  export class URI {
    static isUri(value: unknown): value is URI;
    static parse(value: string, strict?: boolean): URI;
    static file(path: string): URI;
    static from(components: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }, strict?: boolean): URI;
    static joinPath(uri: URI, ...segments: string[]): URI;
    static revive(value: unknown): URI;
    protected constructor();
    readonly scheme: string;
    readonly authority: string;
    readonly path: string;
    readonly query: string;
    readonly fragment: string;
    readonly fsPath: string;
    with(change: { scheme?: string; authority?: string | null; path?: string | null; query?: string | null; fragment?: string | null }): URI;
    toString(skipEncoding?: boolean): string;
    toJSON(): unknown;
  }
}
