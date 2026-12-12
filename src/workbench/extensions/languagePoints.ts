// The contribution points for languages: which there are, how they are
// coloured, and how they are typed (SRS EXT-5).

import { DisposableStore, toDisposable } from "../../base/event";
import { FILE_PRIORITY, parseLanguageConfiguration, setLanguageConfiguration } from "../../editor-core/languageConfiguration";
import { registerLanguage, whenLanguageUsed } from "../../editor-core/languages";
import { registerGrammar } from "../../editor-core/textmate";
import { errorMessage } from "../../platform/ipc";
import { contributeJsonSchema } from "../jsonSchemas";
import { contributeSnippets } from "../snippets/snippets";
import { registerLanguageIcon } from "../themes/fileIcons";
import { contributionPoint, isObject, objects, readExtensionFile, text, texts, type Contributor } from "./contributions";

const record = (value: unknown): Record<string, string> | undefined =>
  isObject(value) ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string")) : undefined;

/** Reads a language's configuration once text in it is shown. */
function configurationFile(extension: Contributor, language: string, path: string) {
  const store = new DisposableStore();
  let gone = false;
  store.add(toDisposable(() => (gone = true)));
  store.add(
    whenLanguageUsed(language, () => {
      void readExtensionFile(path).then(
        (found) => {
          if (!gone) store.add(setLanguageConfiguration(language, parseLanguageConfiguration(found), FILE_PRIORITY));
        },
        (error) => extension.warn(`Cannot read how ${language} is typed: ${errorMessage(error)}`),
      );
    }),
  );
  return store;
}

export function registerLanguagePoints(): void {
  contributionPoint("languages", (extension, value) => {
    const store = new DisposableStore();
    for (const language of objects(value)) {
      const id = text(language.id);
      if (!id) {
        extension.warn("A language has no id.");
        continue;
      }
      store.add(
        registerLanguage({
          id,
          aliases: texts(language.aliases),
          extensions: texts(language.extensions),
          filenames: texts(language.filenames),
          filenamePatterns: texts(language.filenamePatterns),
          firstLine: text(language.firstLine),
          mimetypes: texts(language.mimetypes),
        }),
      );
      const icon = isObject(language.icon) ? language.icon : {};
      const [light, dark] = [extension.file(icon.light), extension.file(icon.dark)];
      if (light || dark) store.add(registerLanguageIcon(id, { light: (light ?? dark)!, dark: (dark ?? light)! }));
      const path = extension.file(language.configuration);
      if (path) store.add(configurationFile(extension, id, path));
      else if (language.configuration) extension.warn(`The configuration of ${id} is not a file of the extension.`);
    }
    return store;
  });

  contributionPoint("snippets", (extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const path = extension.file(entry.path);
      if (!path) extension.warn("Snippets need a file of the extension.");
      else for (const language of entry.language === undefined ? [undefined] : texts(entry.language)) store.add(contributeSnippets({ extension: extension.name, path, language }));
    }
    return store;
  });

  contributionPoint("jsonValidation", (extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const fileMatch = texts(entry.fileMatch);
      const address = text(entry.url);
      if (!fileMatch.length || !address) {
        extension.warn("A JSON schema needs a fileMatch and a url.");
        continue;
      }
      // Other addresses are for VS Code's JSON extension, which loads them itself.
      if (/^[a-z][\w+.-]+:/i.test(address)) continue;
      const path = extension.file(address);
      if (path) store.add(contributeJsonSchema({ fileMatch, path }));
      else extension.warn(`The JSON schema ${address} is not a file of the extension.`);
    }
    return store;
  });

  contributionPoint("grammars", (extension, value) => {
    const store = new DisposableStore();
    for (const grammar of objects(value)) {
      const scopeName = text(grammar.scopeName);
      const path = extension.file(grammar.path);
      if (!scopeName || !path) {
        extension.warn(`The grammar ${scopeName ?? ""} has no scopeName, or no file in the extension.`);
        continue;
      }
      store.add(
        registerGrammar({
          scopeName,
          language: text(grammar.language),
          path,
          embeddedLanguages: record(grammar.embeddedLanguages),
          tokenTypes: record(grammar.tokenTypes),
          injectTo: texts(grammar.injectTo),
          balancedBracketScopes: grammar.balancedBracketScopes === undefined ? undefined : texts(grammar.balancedBracketScopes),
          unbalancedBracketScopes: texts(grammar.unbalancedBracketScopes),
          read: () => readExtensionFile(path),
        }),
      );
    }
    return store;
  });
}
