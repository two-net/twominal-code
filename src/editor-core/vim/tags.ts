// Finding the pair of tags around a place, for `it` and `at`. It reads the
// text itself, so it works in HTML, XML, Vue and JSX alike, whether or not
// the language is known.

export interface TagPair {
  /** Offsets of `<div …>` and of `</div>`. */
  open: [from: number, to: number];
  close: [from: number, to: number];
}

const NAME = /[A-Za-z_$][\w$.:-]*/y;

/** Where the tag that starts at `from` ends, past quoted text and JSX's `{…}`; undefined if it does not. */
function endOfTag(text: string, from: number): number | undefined {
  let braces = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || (c === "`" && braces)) {
      const end = text.indexOf(c, i + 1);
      if (end < 0) return undefined;
      i = end;
    } else if (c === "{") braces++;
    else if (c === "}") braces--;
    else if (braces > 0) continue;
    else if (c === ">") return i + 1;
    else if (c === "<") return undefined;
  }
  return undefined;
}

/** The innermost pair of tags that `offset` is in or on. */
export function enclosingTags(text: string, offset: number): TagPair | undefined {
  const open: { name: string; from: number; to: number }[] = [];
  let i = text.indexOf("<");
  while (i >= 0) {
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      i = text.indexOf("<", end < 0 ? text.length : end + 3);
      continue;
    }
    const closing = text[i + 1] === "/";
    const start = i + (closing ? 2 : 1);
    NAME.lastIndex = start;
    // `<>` and `</>` are a pair in JSX.
    const name = NAME.exec(text)?.[0] ?? "";
    const end = name || text[start] === ">" ? endOfTag(text, start + name.length) : undefined;
    if (end === undefined) {
      i = text.indexOf("<", i + 1);
      continue;
    }
    if (closing) {
      // Tags left open inside, such as `<br>`, or what only looked like one.
      const at = open.findLastIndex((t) => t.name === name);
      if (at >= 0) {
        const pair = open[at];
        open.length = at;
        if (pair.from <= offset && offset < end) return { open: [pair.from, pair.to], close: [i, end] };
      }
    } else if (text[end - 2] !== "/") open.push({ name, from: i, to: end });
    i = text.indexOf("<", end);
  }
  return undefined;
}
