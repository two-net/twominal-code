// The contribution points for how the app looks: themes of colours and of
// icons, and the colours and icons that extensions add (SRS EXT-5, EXT-11).

import { DisposableStore, type Disposable } from "../../base/event";
import { basename } from "../../base/paths";
import { registerColors, type ContributedColor } from "../themes/contributedColors";
import { readTheme, themeType } from "../themes/themeFile";
import { iconCharacter, readFileIconTheme } from "../themes/fileIconTheme";
import { registerFileIconTheme } from "../themes/fileIcons";
import { ICON_ID, readProductIconTheme, registerIcons, registerProductIconTheme, type ContributedIcon } from "../themes/productIcons";
import { registerColorTheme } from "../themes/themeService";
import { contributionPoint, isObject, objects, readExtensionFile, text, type Contributor } from "./contributions";

/** VS Code's rule for the ids of colours. */
const COLOR_ID = /^\w+[.\w+]*$/;

/** Adds each theme of icons that has a file. */
function iconThemes(extension: Contributor, value: unknown, add: (known: { id: string; label: string }, path: string) => Disposable): Disposable {
  const store = new DisposableStore();
  for (const theme of objects(value)) {
    const path = extension.file(theme.path);
    const id = text(theme.id);
    if (path && id) store.add(add({ id, label: text(theme.label) ?? id }, path));
    else extension.warn(`The icon theme ${id ?? text(theme.label) ?? ""} needs an id and a file in the extension.`);
  }
  return store;
}

export function registerThemePoints(): void {
  contributionPoint("iconThemes", (extension, value) =>
    iconThemes(extension, value, (known, path) =>
      registerFileIconTheme({ ...known, read: async () => readFileIconTheme(known, await readExtensionFile(path), path, extension.owns) }),
    ),
  );

  contributionPoint("productIconThemes", (extension, value) =>
    iconThemes(extension, value, (known, path) =>
      registerProductIconTheme({ ...known, read: async () => readProductIconTheme(known, await readExtensionFile(path), path, extension.owns) }),
    ),
  );

  contributionPoint("icons", (extension, value) =>
    registerIcons(
      Object.entries(isObject(value) ? value : {}).flatMap(([id, icon]): ContributedIcon[] => {
        const look = isObject(icon) ? icon.default : undefined;
        const description = (isObject(icon) && text(icon.description)) || "";
        if (ICON_ID.test(id)) {
          if (typeof look === "string") return [{ id, description, look }];
          const path = isObject(look) ? extension.file(look.fontPath) : undefined;
          const character = isObject(look) ? text(look.fontCharacter) : undefined;
          if (path && character) return [{ id, description, look: { character: iconCharacter(character), font: { path } } }];
        }
        extension.warn(`The icon ${id} needs the name of another icon, or a font in the extension with a character.`);
        return [];
      }),
    ),
  );

  contributionPoint("themes", (extension, value) => {
    const store = new DisposableStore();
    for (const theme of objects(value)) {
      const path = extension.file(theme.path);
      if (!path) {
        extension.warn(`The theme ${text(theme.label) ?? ""} has no file in the extension.`);
        continue;
      }
      const label = text(theme.label) ?? basename(path);
      const known = { id: text(theme.id) ?? label, label, type: themeType(theme.uiTheme) };
      store.add(registerColorTheme({ ...known, read: () => readTheme(known, path, readExtensionFile) }));
    }
    return store;
  });

  contributionPoint("colors", (extension, value) =>
    registerColors(
      objects(value).flatMap((color): ContributedColor[] => {
        const id = text(color.id);
        if (!id || !COLOR_ID.test(id) || !isObject(color.defaults)) {
          extension.warn(`The color ${id ?? ""} needs an id and defaults.`);
          return [];
        }
        const { light, dark, highContrast, highContrastLight } = color.defaults;
        return [{ id, description: text(color.description) ?? "", defaults: { light: text(light), dark: text(dark), highContrast: text(highContrast), highContrastLight: text(highContrastLight) } }];
      }),
    ),
  );
}
