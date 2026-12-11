// Glob patterns as VS Code reads them in `files.exclude`,
// `files.associations` and search: `**` crosses folders, `*` and `?` stay
// within one name, `{a,b}` is a choice, `[abc]` / `[!abc]` a character set.
// Paths are relative, with `/`.

const cache = new Map<string, RegExp>();

function escape(char: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
}

/** Translates the part of `glob` from `start` until `stop` (a char) or the end. */
function translate(glob: string, start: number, stop?: string): [string, number] {
  let out = "";
  let i = start;
  while (i < glob.length) {
    const char = glob[i];
    if (stop && (char === stop || (stop === "}" && char === ","))) break;
    if (char === "*") {
      if (glob[i + 1] === "*") {
        const atStart = i === 0 || glob[i - 1] === "/";
        const slashAfter = glob[i + 2] === "/";
        const atEnd = i + 2 === glob.length;
        if (atStart && slashAfter) {
          // "**/": any number of folders, including none.
          out += "(?:[^/]*/)*";
          i += 3;
          continue;
        }
        if (atStart && atEnd) {
          out += ".*";
          i += 2;
          continue;
        }
        // "a**b": like "*".
        out += "[^/]*";
        i += 2;
        continue;
      }
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "[") {
      const close = glob.indexOf("]", i + 2);
      if (close < 0) {
        out += "\\[";
      } else {
        let set = glob.slice(i + 1, close);
        const negated = set[0] === "!" || set[0] === "^";
        if (negated) set = set.slice(1);
        set = set.replace(/[\\\]]/g, (c) => `\\${c}`);
        out += negated ? `[^/${set}]` : `[${set}]`;
        i = close;
      }
    } else if (char === "{") {
      const choices: string[] = [];
      let j = i + 1;
      for (;;) {
        const [choice, end] = translate(glob, j, "}");
        choices.push(choice);
        if (end >= glob.length) {
          // No closing brace: treat "{" literally.
          return [out + "\\{" + translate(glob, i + 1)[0], glob.length];
        }
        j = end + 1;
        if (glob[end] === "}") break;
      }
      out += `(?:${choices.join("|")})`;
      i = j;
      continue;
    } else {
      out += escape(char);
    }
    i++;
  }
  return [out, i];
}

export function globToRegExp(glob: string): RegExp {
  let re = cache.get(glob);
  if (!re) {
    re = new RegExp(`^${translate(glob, 0)[0]}$`);
    cache.set(glob, re);
  }
  return re;
}

export function matchGlob(glob: string, path: string): boolean {
  return globToRegExp(glob).test(path);
}

/**
 * VS Code's exclude setting value: a glob maps to `true` (on), `false`
 * (off), or `{ when: "$(basename).ts" }` (on when such a sibling exists).
 */
export type GlobExpression = Record<string, boolean | { when: string } | null | undefined>;

/**
 * Builds a matcher for an exclude expression. `siblings` lets `when`
 * clauses see the other names in the same folder.
 */
export function excludeMatcher(expression: GlobExpression | undefined) {
  const entries = Object.entries(expression ?? {}).filter(([, v]) => v);
  return (relativePath: string, siblings?: () => readonly string[]): boolean => {
    for (const [glob, value] of entries) {
      if (!matchGlob(glob, relativePath)) continue;
      if (value === true) return true;
      if (typeof value === "object" && value && typeof value.when === "string") {
        const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
        const dot = name.lastIndexOf(".");
        const basename = dot > 0 ? name.slice(0, dot) : name;
        const wanted = value.when.replace(/\$\(basename\)/g, basename);
        if (siblings?.().includes(wanted)) return true;
      }
    }
    return false;
  };
}
