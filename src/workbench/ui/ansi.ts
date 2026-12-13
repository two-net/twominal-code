// Text with the colours that programs print for a terminal, for places that
// are none.

export interface AnsiStyle {
  /** A number is one of the terminal's 16 colours. */
  color?: number | string;
  background?: number | string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}
interface AnsiPart {
  text: string;
  style: AnsiStyle;
}

const LEVELS = [0, 95, 135, 175, 215, 255];
/** One of the 256 colours. */
function indexed(index: number): number | string {
  if (index < 16) return index;
  if (index >= 232) {
    const grey = 8 + (index - 232) * 10;
    return `rgb(${grey}, ${grey}, ${grey})`;
  }
  const at = index - 16;
  return `rgb(${LEVELS[Math.floor(at / 36)]}, ${LEVELS[Math.floor(at / 6) % 6]}, ${LEVELS[at % 6]})`;
}

function styled(style: AnsiStyle, codes: readonly number[]): AnsiStyle {
  let now = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!;
    const which = code >= 40 && code < 50 ? "background" : "color";
    if (code === 0) now = {};
    else if (code === 1) now.bold = true;
    else if (code === 2) now.dim = true;
    else if (code === 3) now.italic = true;
    else if (code === 4) now.underline = true;
    else if (code === 22) now.bold = now.dim = undefined;
    else if (code === 23) now.italic = undefined;
    else if (code === 24) now.underline = undefined;
    else if ((code >= 30 && code <= 37) || (code >= 40 && code <= 47)) now[which] = code % 10;
    else if (code >= 90 && code <= 97) now.color = code - 90 + 8;
    else if (code >= 100 && code <= 107) now.background = code - 100 + 8;
    else if (code === 39 || code === 49) now[which] = undefined;
    else if (code === 38 || code === 48) {
      if (codes[i + 1] === 5) {
        now[which] = indexed(codes[i + 2] ?? 0);
        i += 2;
      } else if (codes[i + 1] === 2) {
        now[which] = `rgb(${codes[i + 2] ?? 0}, ${codes[i + 3] ?? 0}, ${codes[i + 4] ?? 0})`;
        i += 4;
      }
    }
  }
  return now;
}

// What sets a colour; other sequences, which are left out; and titles and links.
const SEQUENCE = /\x1b\[([\d;:]*)m|\x1b\[[\d;:?<=>]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export function ansiParts(text: string): AnsiPart[] {
  const parts: AnsiPart[] = [];
  let style: AnsiStyle = {};
  let last = 0;
  // A line that was written again shows as it was last.
  const plain = text.replace(/\r+\n/g, "\n").replace(/[^\n\r]*\r(?=[^\n])/g, "");
  const add = (end: number) => {
    if (end > last) parts.push({ text: plain.slice(last, end), style });
  };
  for (const found of plain.matchAll(SEQUENCE)) {
    add(found.index);
    last = found.index + found[0].length;
    if (found[1] !== undefined) style = styled(style, found[1].split(/[;:]/).map(Number));
  }
  add(plain.length);
  return parts;
}
