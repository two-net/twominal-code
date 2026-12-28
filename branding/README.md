# Twominal Code brand guide

How Twominal Code names and presents itself (SRS §3.1, ID-1 and ID-2).

## Name

- The product is **Twominal Code**: two words, capital T and C. Don't shorten it to "Twominal" or "Code" on its own.
- The command-line launcher is **`twc`**, always in lower case and code style.
- Twominal Code runs VS Code extensions, and it may say so: "runs VS Code extensions" and "compatible with Visual Studio Code extensions" are fine. Never present Visual Studio Code's name or logo as our own, and never call Twominal Code "VS Code" or "a version of VS Code" (SRS C3).
- Visual Studio Code is a trademark of Microsoft Corporation. Twominal Code is not affiliated with or endorsed by Microsoft.

## Using the name and the mark

The code is under the [MIT License](../LICENSE). The name **Twominal Code** and the `»_` mark are not: that is the files in this folder, [`src/assets/logo.svg`](../src/assets/logo.svg) and the icons in `src-tauri/icons/`.

- A version that you change for yourself may keep them.
- A version that you give to others needs a name and an icon of its own, so that nobody takes it for this app.
- Saying what it is based on, such as "based on Twominal Code", is fine, and so is naming Twominal Code when you write about it.

## Logo

The mark is a double prompt and a cursor, `»_`: two chevrons in ember and amber, followed by a cream cursor, on a dark graphite tile.

| File | Use |
|---|---|
| [`app-icon.svg`](app-icon.svg) | Master for every app icon. 1024×1024 canvas with an 824×824 tile, following the macOS icon grid. |
| [`../src/assets/logo.svg`](../src/assets/logo.svg) | The same mark without margins, for use in the app (welcome view, splash screen). Keep it in sync with the master. |

- Use the mark as it is. Don't recolor, rotate, outline or stretch it, and don't separate the chevrons from the cursor.
- Keep clear space of at least a quarter of the tile's width around it.
- The smallest size is 16 px. Below 32 px, use the generated PNGs rather than scaling the SVG.

### Regenerating the app icons

All files in `src-tauri/icons/` are generated from the master. From `src-tauri/`:

```sh
cargo tauri icon ../branding/app-icon.svg
rm -rf icons/android icons/ios   # desktop only (SRS A1)
```

Keep the SVG free of `<text>`: the renderer has no fonts.

## Color

The same tokens are defined as CSS custom properties in [`src/styles.css`](../src/styles.css).

| Token | Hex | Use |
|---|---|---|
| `--tc-ink-900` | `#131416` | Tile gradient, dark end |
| `--tc-ink-800` | `#2C2E33` | Tile gradient, light end |
| `--tc-ember-400` / `--tc-ember-500` | `#FF9A5A` / `#FF6B3D` | First chevron |
| `--tc-amber-300` / `--tc-amber-500` | `#FFD27A` / `#FFB547` | Second chevron; accent text on dark backgrounds |
| `--tc-ember-700` | `#B8441C` | Accent text on light backgrounds |
| `--tc-cream` | `#FFF1DA` | Cursor |
| `--tc-paper` | `#FFFFFF` | Light background |

Interface roles, with their contrast against the background:

| Role | Light | Dark |
|---|---|---|
| `--tc-bg` | `#FFFFFF` | `#121314` |
| `--tc-fg` (body text) | `#202020`, 16.3:1 | `#BFBFBF`, 10.1:1 |
| `--tc-fg-muted` | `#5D5D5D`, 6.6:1 | `#AAAAAA`, 8.0:1 |
| `--tc-accent` | `#B95800`, 4.7:1 | `#63C461`, 8.5:1 |
| `--tc-surface` (code, chips) | `#ECECEC` | `#242526` |

These are the colours of the page before a theme loads. The workbench, editor and terminal take theirs from the two shipped themes, [`twominalDark.ts`](../src/workbench/themes/twominalDark.ts) and [`twominalLight.ts`](../src/workbench/themes/twominalLight.ts), and these roles are theirs: the colours of VS Code's Light 2026 and Dark 2026, with an orange accent in Light and a green one in Dark in place of the blue ones.

The bright ember and amber are for the mark and other graphics. Don't use them for text on light backgrounds: they fall below 4.5:1.

## Type

The interface uses the operating system's UI font (`--tc-font-ui`). Code uses the font of the editor's settings (`--tc-font-code`, with `--tc-code-features`), which is the bundled Cascadia Code by default. The wordmark is the product name set in the UI font at weight 600.
