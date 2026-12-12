// Reads a string piece by piece, with the methods of CodeMirror's
// StringStream that the engine's command-line parser calls.

import type { StringStream as Stream } from "@replit/codemirror-vim-core";

type Pattern = string | RegExp | ((ch: string) => boolean);

export class StringStream implements Stream {
  pos = 0;
  start = 0;

  constructor(readonly string: string) {}

  eol(): boolean {
    return this.pos >= this.string.length;
  }
  sol(): boolean {
    return this.pos === 0;
  }
  peek(): string | undefined {
    return this.string.charAt(this.pos) || undefined;
  }
  next(): string | undefined {
    return this.eol() ? undefined : this.string.charAt(this.pos++);
  }
  eat(pattern: Pattern): string | undefined {
    const ch = this.peek();
    if (!ch) return undefined;
    const ok = typeof pattern === "string" ? ch === pattern : pattern instanceof RegExp ? pattern.test(ch) : pattern(ch);
    return ok ? this.next() : undefined;
  }
  eatWhile(pattern: Pattern): boolean {
    const from = this.pos;
    while (this.eat(pattern));
    return this.pos > from;
  }
  eatSpace(): boolean {
    return this.eatWhile(/\s/);
  }
  skipToEnd(): void {
    this.pos = this.string.length;
  }
  skipTo(ch: string): boolean {
    const found = this.string.indexOf(ch, this.pos);
    if (found < 0) return false;
    this.pos = found;
    return true;
  }
  backUp(n: number): void {
    this.pos -= n;
  }
  column(): number {
    return this.start;
  }
  indentation(): number {
    return /^\s*/.exec(this.string)![0].length;
  }
  match(pattern: string | RegExp, consume = true, caseInsensitive = false): boolean | RegExpMatchArray | null {
    const rest = this.string.slice(this.pos);
    if (typeof pattern === "string") {
      const fold = (s: string) => (caseInsensitive ? s.toLowerCase() : s);
      if (!fold(rest).startsWith(fold(pattern))) return null;
      if (consume) this.pos += pattern.length;
      return true;
    }
    const match = rest.match(pattern);
    if (match && match.index! > 0) return null;
    if (match && consume) this.pos += match[0].length;
    return match;
  }
  current(): string {
    return this.string.slice(this.start, this.pos);
  }
}
