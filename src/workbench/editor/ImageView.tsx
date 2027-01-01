// Pictures in an editor: a file by itself, or two versions of it side by
// side. They follow what they show, on the disk as well as in Git.

import { useEffect, useMemo, useState } from "preact/hooks";
import { t } from "../../base/l10n";
import { basename, extname, isEqualOrParent } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { resources } from "../../editor-core/resources";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, isPlatformError } from "../../platform/ipc";
import type { ImageDiffInput } from "./editors";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};

/** What is at an address: nothing if there is no such file, or why it cannot be read. */
interface Loaded {
  bytes?: Uint8Array;
  error?: string;
}

async function load(uri: monaco.Uri): Promise<Loaded> {
  try {
    const { bytes } = await (await resources.store(uri)).read();
    // Git's side of a file that was added or deleted is empty.
    return bytes.length ? { bytes } : {};
  } catch (err) {
    return isPlatformError(err, "ENOENT") ? {} : { error: errorMessage(err) };
  }
}

function isSame(a: Loaded | undefined, b: Loaded): boolean {
  if (!a || a.error !== b.error || a.bytes?.length !== b.bytes?.length) return false;
  return !a.bytes || a.bytes.every((byte, i) => byte === b.bytes![i]);
}

/** What is at an address, now and after each change. Undefined until it is read. */
function useLoaded(uri: monaco.Uri): Loaded | undefined {
  const [loaded, setLoaded] = useState<Loaded>();
  const address = uri.toString();
  useEffect(() => {
    let latest = 0;
    const read = async () => {
      const turn = ++latest;
      const next = await load(uri);
      // The same again must not make the picture blink.
      if (turn === latest) setLoaded((last) => (isSame(last, next) ? last : next));
    };
    void read();
    const listeners = [
      textFiles.onDidChangeDisk((changes) => {
        if (uri.scheme === "file" && changes.some(({ path }) => isEqualOrParent(uri.fsPath, path))) void read();
      }),
      resources.onDidChange((uris) => {
        if (uris.some((one) => one.toString() === address)) void read();
      }),
    ];
    return () => {
      latest = -1;
      for (const listener of listeners) listener.dispose();
    };
  }, [address]);
  return loaded;
}

/** `caption`: which of the versions it is. `missing`: what to say if there is none. */
function Picture({ uri, name, caption, missing }: { uri: monaco.Uri; name: string; caption?: string; missing: string }) {
  const loaded = useLoaded(uri);
  const bytes = loaded?.bytes;
  const url = useMemo(() => bytes && URL.createObjectURL(new Blob([bytes as BlobPart], { type: MIME[extname(uri.path).toLowerCase()] ?? "application/octet-stream" })), [bytes]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  const [actual, setActual] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number }>();
  /** The address of one that is no picture. */
  const [broken, setBroken] = useState<string>();
  if (!loaded) return null;
  if (!bytes || !url || broken === url) {
    return <div class="editor-placeholder">{loaded.error ?? (bytes ? t("This cannot be shown as a picture.") : missing)}</div>;
  }
  const zoom = actual ? t("Fit to window") : t("Show actual size");
  return (
    <div
      class={`image-view${actual ? " actual" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={`${name}: ${zoom}`}
      onClick={() => setActual(!actual)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        setActual(!actual);
      }}
      title={zoom}
    >
      <img src={url} alt={name} onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setSize({ w: naturalWidth, h: naturalHeight })} onError={() => setBroken(url)} />
      {size && size.w > 0 && (
        <div class="image-info">
          {caption && `${caption} · `}
          {size.w}×{size.h} · {formatBytes(bytes.length)}
        </div>
      )}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return t("{0} KB", (bytes / 1024).toFixed(1));
  return t("{0} MB", (bytes / 1024 / 1024).toFixed(1));
}

export function ImageView({ path }: { path: string }) {
  return <Picture key={path} uri={monaco.Uri.file(path)} name={basename(path)} missing={t("There is no picture in this file.")} />;
}

export function ImageDiff({ input: { label, original, modified } }: { input: ImageDiffInput }) {
  return (
    <div class="image-diff">
      <div class="image-diff-side">
        <Picture uri={original} name={t("{0}, before", label)} caption={t("Before")} missing={t("There was no picture before.")} />
      </div>
      <div class="image-diff-side">
        <Picture uri={modified} name={t("{0}, after", label)} caption={t("After")} missing={t("There is no picture any more.")} />
      </div>
    </div>
  );
}
