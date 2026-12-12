// Colours text with TextMate grammars, as VS Code does (SRS EXT-5). The
// grammars come from extensions, built-in ones included. The engine is
// Microsoft's vscode-textmate, with Oniguruma for the patterns.
//
// Monaco keeps the colours of its theme in a table, and a token names a row
// of it. So the engine makes that table, and Monaco's theme starts with it
// (monaco.ts).

import { ILanguageService } from "monaco-editor/editor/common/languages/language";
import { EncodedTokenizationResult, TokenizationRegistry, type IState, type ITokenizationSupport } from "monaco-editor/editor/common/languages";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { INITIAL, parseRawGrammar, Registry, type IGrammar, type IOnigLib, type IRawTheme, type StateStack } from "vscode-textmate";
import { Emitter, toDisposable, type Disposable } from "../base/event";
import { isLanguageUsed } from "./languages";
import { settings } from "./settings";

/** What an extension's manifest says about a grammar. */
export interface GrammarDescription {
  scopeName: string;
  /** The language it colours; without one, other grammars include it. */
  language?: string;
  /** Its file. A `.json` one is JSON, any other a property list. */
  path: string;
  /** Languages inside this one, by the scope of their text. */
  embeddedLanguages?: Readonly<Record<string, string>>;
  /** By selector: "string", "comment", "regex" or "other". */
  tokenTypes?: Readonly<Record<string, string>>;
  /** Grammars it adds its rules to. */
  injectTo?: readonly string[];
  balancedBracketScopes?: readonly string[];
  unbalancedBracketScopes?: readonly string[];
  read(): Promise<string>;
}

/** A colour rule of a theme. */
export interface TokenColor {
  scope?: string | readonly string[];
  settings: { foreground?: string; background?: string; fontStyle?: string };
}

const TOKEN_TYPES: Readonly<Record<string, number>> = { other: 0, comment: 1, string: 2, regex: 3 };
/** How long one line may take. The rest of it keeps the last colour. */
const LINE_TIME = 500;
/** VS Code's default for `editor.maxTokenizationLineLength`. */
const MAX_LINE = 20_000;

const grammars: GrammarDescription[] = [];
let theme: IRawTheme = { settings: [] };
let registry: Registry | undefined;
/** Told when a grammar cannot be read. */
let report: (message: string) => void = (message) => console.warn(message);
export const setGrammarReporter = (to: typeof report) => void (report = to);

let engine: Promise<IOnigLib> | undefined;
/** Loads Oniguruma, with the first grammar. */
function oniguruma(): Promise<IOnigLib> {
  engine ??= (async () => {
    const [{ createOnigScanner, createOnigString, loadWASM }, { default: address }] = await Promise.all([import("vscode-oniguruma"), import("vscode-oniguruma/release/onig.wasm?url")]);
    await loadWASM(await loadBytes(address));
    return { createOnigScanner, createOnigString } as unknown as IOnigLib;
  })();
  return engine;
}

let loadBytes = async (address: string): Promise<ArrayBuffer> => (await fetch(address)).arrayBuffer();
/** For tests, which have no server. */
export const setWasmLoader = (load: typeof loadBytes) => void (loadBytes = load);

const last = (find: (grammar: GrammarDescription) => boolean) => grammars.findLast(find);

function current(): Registry {
  registry ??= new Registry({
    onigLib: oniguruma(),
    theme,
    loadGrammar: async (scope) => {
      const grammar = last((g) => g.scopeName === scope);
      if (!grammar) return null;
      try {
        return parseRawGrammar(await grammar.read(), grammar.path);
      } catch (error) {
        report(`Cannot read the grammar ${grammar.path}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    },
    // A grammar for "text.html" also gets what is for "text" (as in VS Code).
    getInjections: (scope) => {
      const parts = scope.split(".");
      const scopes = new Set(parts.map((_, i) => parts.slice(0, i + 1).join(".")));
      return grammars.filter((g) => g.injectTo?.some((to) => scopes.has(to))).map((g) => g.scopeName);
    },
  });
  return registry;
}

const encode = (language: string) => StandaloneServices.get(ILanguageService).languageIdCodec.encodeLanguageId(language);

/** One language's tokens, for Monaco. */
class GrammarTokens implements ITokenizationSupport {
  /** Numbers of languages whose text has been seen inside this one. */
  private readonly seen = new Set<number>();

  constructor(
    private readonly language: string,
    private readonly grammar: IGrammar,
    private readonly embedded: ReadonlyMap<number, string>,
  ) {}

  getInitialState(): IState {
    return INITIAL as unknown as IState;
  }

  tokenize(): never {
    throw new Error("Only encoded tokens are supported.");
  }

  tokenizeEncoded(line: string, _hasEOL: boolean, state: IState): EncodedTokenizationResult {
    const max = settings().get<number>("editor.maxTokenizationLineLength") ?? MAX_LINE;
    if (line.length >= max) return new EncodedTokenizationResult(this.plain(), [], state);
    const result = this.grammar.tokenizeLine2(line, state as unknown as StateStack, LINE_TIME);
    if (result.stoppedEarly) return new EncodedTokenizationResult(result.tokens, [], state);
    if (this.embedded.size) this.note(result.tokens);
    return new EncodedTokenizationResult(result.tokens, [], result.ruleStack as unknown as IState);
  }

  /** One token without a colour: the default foreground and background, 1 and 2. */
  private plain(): Uint32Array {
    return new Uint32Array([0, (encode(this.language) | (1 << 15) | (2 << 24)) >>> 0]);
  }

  /** An embedded language needs its brackets and comments as well. */
  private note(tokens: Uint32Array): void {
    for (let i = 1; i < tokens.length; i += 2) {
      const id = tokens[i] & 0xff;
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      const language = this.embedded.get(id);
      if (language) StandaloneServices.get(ILanguageService).requestBasicLanguageFeatures(language);
    }
  }
}

async function load(grammar: GrammarDescription): Promise<ITokenizationSupport | null> {
  const embedded = Object.entries(grammar.embeddedLanguages ?? {})
    .map(([scope, language]) => ({ scope, language, id: encode(language) }))
    .filter(({ id }) => id !== 0);
  const loaded = await current()
    .loadGrammarWithConfiguration(grammar.scopeName, encode(grammar.language!), {
      embeddedLanguages: Object.fromEntries(embedded.map(({ scope, id }) => [scope, id])),
      tokenTypes: Object.fromEntries(Object.entries(grammar.tokenTypes ?? {}).flatMap(([selector, type]) => (type in TOKEN_TYPES ? [[selector, TOKEN_TYPES[type]]] : []))),
      balancedBracketSelectors: [...(grammar.balancedBracketScopes ?? ["*"])],
      unbalancedBracketSelectors: [...(grammar.unbalancedBracketScopes ?? [])],
    })
    .catch((error: unknown) => {
      report(`Cannot load the grammar of ${grammar.language}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
  return loaded && new GrammarTokens(grammar.language!, loaded, new Map(embedded.map(({ id, language }) => [id, language])));
}

// ---- Which grammar colours which language ----

/** What is registered with Monaco, by language. */
const active = new Map<string, Disposable>();
let pending = false;
const changes = new Emitter<void>();
export const onDidChangeGrammars = changes.event;
/** Whether a grammar colours the language. */
export const isGrammarFor = (language: string): boolean => active.has(language);

/** Registers every language anew, soon: a grammar can be a part of any other. */
function refresh(): void {
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    registry = undefined;
    for (const one of active.values()) one.dispose();
    active.clear();
    for (const language of new Set(grammars.map((g) => g.language))) {
      if (language) active.set(language, activate(language));
    }
    changes.fire();
  });
}

function activate(language: string): Disposable {
  const grammar = last((g) => g.language === language)!;
  let support: Promise<ITokenizationSupport | null> | undefined;
  const factory = TokenizationRegistry.registerFactory(language, {
    // Monaco asks when the first text in the language is shown.
    get tokenizationSupport() {
      return (support ??= load(grammar));
    },
  });
  // For text that is shown already, Monaco does not ask again.
  if (isLanguageUsed(language)) void TokenizationRegistry.getOrCreate(language);
  return factory;
}

/** Adds a grammar. If two are for one language, the one that was added last colours it. */
export function registerGrammar(grammar: GrammarDescription): Disposable {
  grammars.push(grammar);
  refresh();
  return toDisposable(() => {
    grammars.splice(grammars.indexOf(grammar), 1);
    refresh();
  });
}

/**
 * Uses a theme's colours. Gives the table for Monaco's theme, from row 1 on.
 * Every colour must be a `#rrggbb`: Monaco keeps no others apart.
 */
export function setTokenColors(colors: readonly TokenColor[], foreground: string, background: string): string[] {
  theme = { settings: [{ settings: { foreground, background } }, ...colors.map(({ scope, settings }) => ({ scope: typeof scope === "string" ? scope : [...(scope ?? [])], settings }))] };
  // Rows 1 and 2 are the default colours, for Monaco as well.
  const engine = registry ?? new Registry({ onigLib: new Promise(() => undefined), loadGrammar: async () => null });
  engine.setTheme(theme);
  return engine.getColorMap().slice(1);
}

/** The scopes of a line, for the command that shows them, and for tests. */
export async function scopesOf(language: string, line: string): Promise<{ text: string; scopes: string[] }[]> {
  const grammar = last((g) => g.language === language);
  const loaded = grammar && (await current().loadGrammar(grammar.scopeName));
  return loaded ? loaded.tokenizeLine(line, INITIAL).tokens.map((t) => ({ text: line.slice(t.startIndex, t.endIndex), scopes: t.scopes })) : [];
}
