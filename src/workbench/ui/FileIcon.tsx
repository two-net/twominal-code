// The icon of a file or folder, from the file icon theme in use.

import { slotOf } from "../themes/colorTheme";
import { shownIcon } from "../themes/fileIcons";
import { activeTheme, themeColor } from "../themes/themeService";
import { Codicon } from "./labels";
import { picture } from "./pictures";

interface FileLike {
  path: string;
  kind?: "file" | "folder" | "rootFolder";
}

/** A codicon in a colour of the theme, by its id. */
interface ColoredIcon {
  codicon: string;
  color?: string;
}
/** Pictures by their paths, for light and for dark themes. */
interface PictureIcon {
  light: string;
  dark: string;
}

/** An icon in a list: a codicon, a picture, or that of a file or folder. */
export type ItemIcon = string | FileLike | ColoredIcon | PictureIcon;

export interface FileIconProps extends FileLike {
  expanded?: boolean;
  class?: string;
}

export function AnyIcon({ icon, class: extra }: { icon: ItemIcon; class?: string }) {
  if (typeof icon === "string") return <Codicon name={icon} class={extra} />;
  if ("codicon" in icon) {
    const color = icon.color && themeColor(icon.color);
    return <Codicon name={icon.codicon} class={extra} style={color ? { color } : undefined} />;
  }
  if ("light" in icon) {
    const address = picture(icon[slotOf(activeTheme.value)]).value;
    return (
      <span class={`file-icon${extra ? ` ${extra}` : ""}`} aria-hidden>
        {address && <img src={address} alt="" draggable={false} />}
      </span>
    );
  }
  return <FileIcon {...icon} class={extra} />;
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
