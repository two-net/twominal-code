// The app's own file icons: a codicon for a file, by name. A file icon theme
// takes their place (themes/fileIcons.ts).

import { basename, extname } from "../../base/paths";

const BY_EXTENSION: Record<string, string> = {
  ".json": "json",
  ".jsonc": "json",
  ".md": "markdown",
  ".markdown": "markdown",
  ".png": "file-media",
  ".jpg": "file-media",
  ".jpeg": "file-media",
  ".gif": "file-media",
  ".webp": "file-media",
  ".svg": "file-media",
  ".ico": "file-media",
  ".bmp": "file-media",
  ".avif": "file-media",
  ".mp4": "file-media",
  ".m4v": "file-media",
  ".mov": "file-media",
  ".webm": "file-media",
  ".zip": "file-zip",
  ".gz": "file-zip",
  ".tgz": "file-zip",
  ".tar": "file-zip",
  ".pdf": "file-pdf",
  ".exe": "file-binary",
  ".dll": "file-binary",
  ".so": "file-binary",
  ".dylib": "file-binary",
  ".wasm": "file-binary",
};

const CODE = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".rs", ".go", ".py", ".rb", ".java", ".kt", ".swift",
  ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".php", ".css", ".scss", ".less", ".html", ".htm", ".vue", ".svelte",
  ".sh", ".zsh", ".bash", ".fish", ".ps1", ".lua", ".sql", ".toml", ".yaml", ".yml", ".xml", ".dart", ".scala", ".zig",
]);

export function codiconFor(path: string): string {
  const name = basename(path).toLowerCase();
  if (name === ".gitignore" || name === ".gitattributes" || name === ".gitmodules") return "source-control";
  if (name === "license" || name.startsWith("license.")) return "law";
  if (name === "dockerfile") return "file-code";
  const ext = extname(name);
  if (BY_EXTENSION[ext]) return BY_EXTENSION[ext];
  if (CODE.has(ext)) return "file-code";
  return "file";
}
