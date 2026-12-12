// The icon of a file or folder, from the file icon theme in use.

import { shownIcon } from "../themes/fileIcons";
import { Codicon } from "./labels";

interface FileLike {
  path: string;
  kind?: "file" | "folder" | "rootFolder";
}

/** An icon in a list: a codicon, or that of a file or folder. */
export type ItemIcon = string | FileLike;

export interface FileIconProps extends FileLike {
  expanded?: boolean;
  class?: string;
}

export function AnyIcon({ icon, class: extra }: { icon: ItemIcon; class?: string }) {
  return typeof icon === "string" ? <Codicon name={icon} class={extra} /> : <FileIcon {...icon} class={extra} />;
}

export function FileIcon({ path, kind = "file", expanded, class: extra }: FileIconProps) {
  const icon = shownIcon({ path, kind, expanded });
  if (!icon) return null;
  if (icon.kind === "codicon") return <Codicon name={icon.name} class={extra} />;
  const name = `file-icon${extra ? ` ${extra}` : ""}`;
  if (icon.kind === "image") {
    return (
      <span class={name} aria-hidden>
        {icon.address && <img src={icon.address} alt="" draggable={false} />}
      </span>
    );
  }
  return (
    <span class={name} aria-hidden>
      <span style={{ fontFamily: icon.family, color: icon.color, fontSize: icon.size }}>{icon.text}</span>
    </span>
  );
}
