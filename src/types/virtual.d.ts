// Modules that vite.config.ts makes.

declare module "virtual:monaco-texts" {
  /** Loads Monaco's own texts, by language. */
  export const monacoTexts: Readonly<Record<string, (() => Promise<unknown>) | undefined>>;
}
