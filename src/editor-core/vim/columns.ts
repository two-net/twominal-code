// Columns as they are seen: a tab goes to the next tab stop, and wide
// characters take two. Moving up and down keeps this column.

/** CJK, Hangul, full-width forms and emoji. */
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;

const widthOf = (char: string, column: number, tabSize: number) => (char === "\t" ? tabSize - (column % tabSize) : WIDE.test(char) ? 2 : 1);

/** The column that the character at `index` is seen in. */
export function visibleColumn(text: string, index: number, tabSize: number): number {
  let column = 0;
  let at = 0;
  for (const char of text) {
    if (at >= index) break;
    column += widthOf(char, column, tabSize);
    at += char.length;
  }
  return column;
}

/** The index of the character that covers a column, or the text's end. */
export function indexAtColumn(text: string, column: number, tabSize: number): number {
  let seen = 0;
  let at = 0;
  for (const char of text) {
    seen += widthOf(char, seen, tabSize);
    if (seen > column) return at;
    at += char.length;
  }
  return at;
}
