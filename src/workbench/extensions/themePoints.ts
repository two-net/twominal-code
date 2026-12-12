// The contribution points for how the app looks: colour themes and the
// colours that extensions add (SRS EXT-5, EXT-11).

import { DisposableStore } from "../../base/event";
import { basename } from "../../base/paths";
import { registerColors, type ContributedColor } from "../themes/contributedColors";
import { readTheme, themeType } from "../themes/themeFile";
import { registerColorTheme } from "../themes/themeService";
import { contributionPoint, isObject, objects, readExtensionFile, text } from "./contributions";

/** VS Code's rule for the ids of colours. */
const COLOR_ID = /^\w+[.\w+]*$/;

export function registerThemePoints(): void {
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
