// The syntax colours of the two shipped themes: one palette each, spread
// over the names that TextMate grammars give to pieces of text. Names nest,
// and the innermost one with a colour counts.

import type { TokenColor } from "../../editor-core/textmate";

/** Colours as `#rrggbb`. */
export interface SyntaxPalette {
  /** Ordinary text, also for code inside a string. */
  text: string;
  comment: string;
  string: string;
  /** `\n` in a string, and groups in a regular expression. */
  escape: string;
  regexp: string;
  number: string;
  /** true, null, this. */
  constant: string;
  /** Constants with a name of their own, such as members of an enum. */
  named: string;
  keyword: string;
  /** Keywords that decide what runs next: if, return, import. */
  control: string;
  type: string;
  function: string;
  variable: string;
  tag: string;
  /** < and > around a tag. */
  bracket: string;
  attribute: string;
  /** Properties in JSON and YAML, and in style sheets. */
  key: string;
  /** Selectors in style sheets. */
  selector: string;
  link: string;
  inserted: string;
  deleted: string;
  changed: string;
  invalid: string;
}

export function syntaxColors(palette: SyntaxPalette): TokenColor[] {
  const rule = (foreground: string | undefined, scope: readonly string[], fontStyle?: string): TokenColor => ({ scope, settings: { ...(foreground ? { foreground } : {}), ...(fontStyle === undefined ? {} : { fontStyle }) } });
  return [
    rule(palette.comment, ["comment", "punctuation.definition.comment", "comment.block.documentation"]),
    rule(palette.keyword, ["comment.block.documentation storage.type.class", "comment.block.documentation keyword.other"]),

    rule(palette.string, ["string", "punctuation.definition.string", "constant.other.symbol", "meta.attribute-selector string", "markup.inline.raw", "markup.fenced_code.block punctuation.definition.markdown"]),
    rule(palette.regexp, ["string.regexp", "constant.regexp", "keyword.operator.quantifier.regexp", "constant.other.character-class.regexp"]),
    rule(palette.escape, ["constant.character.escape", "constant.character.format", "constant.other.placeholder", "punctuation.definition.group.regexp", "keyword.operator.or.regexp", "keyword.control.anchor.regexp"]),
    // Code inside a string is code again.
    rule(palette.text, ["meta.embedded", "meta.template.expression", "meta.interpolation", "source.groovy.embedded", "string.quoted meta.embedded", "variable.legacy.builtin.python"]),
    rule(palette.keyword, ["punctuation.definition.template-expression", "punctuation.section.embedded", "punctuation.section.interpolation", "meta.interpolation punctuation.definition.interpolation"]),

    rule(palette.number, ["constant.numeric", "keyword.other.unit", "constant.numeric.hex", "constant.other.color", "support.constant.color"]),
    rule(palette.constant, ["constant.language", "variable.language", "support.constant.boolean", "constant.character", "support.constant.handlebars"]),
    rule(palette.named, ["constant.other", "variable.other.constant", "variable.other.enummember", "entity.name.constant", "support.constant"]),

    rule(palette.keyword, ["keyword", "storage", "storage.type", "storage.modifier", "keyword.operator.new", "keyword.operator.expression", "keyword.operator.logical.python", "keyword.operator.wordlike", "keyword.operator.sizeof", "keyword.operator.alignof", "keyword.other.using", "punctuation.definition.preprocessor", "meta.preprocessor"]),
    rule(palette.control, ["keyword.control", "keyword.operator.delete", "keyword.operator.new.cpp", "keyword.other.directive", "keyword.other.operator"]),
    rule(palette.text, ["keyword.operator", "punctuation", "meta.brace", "storage.type.function.arrow punctuation"]),
    rule(palette.keyword, ["storage.type.function.arrow", "punctuation.definition.keyword", "keyword.control.at-rule.css punctuation"]),

    rule(palette.type, ["entity.name.type", "entity.name.class", "entity.name.namespace", "entity.name.scope-resolution", "entity.other.inherited-class", "support.type", "support.class", "storage.type.cs", "storage.type.java", "storage.type.groovy", "storage.type.generic.cs", "storage.type.annotation.java", "storage.type.numeric.go", "storage.type.string.go", "storage.type.boolean.go", "storage.type.byte.go", "storage.type.error.go"]),
    rule(palette.function, ["entity.name.function", "support.function", "meta.function-call entity.name.function", "entity.name.operator.custom-literal", "support.constant.handlebars", "entity.name.function.decorator", "meta.decorator punctuation.decorator", "entity.name.function.macro"]),
    rule(palette.variable, ["variable", "meta.definition.variable.name", "support.variable", "entity.name.variable", "variable.parameter", "variable.other.readwrite", "entity.name.label", "punctuation.definition.variable"]),

    rule(palette.tag, ["entity.name.tag", "meta.tag.sgml.doctype", "entity.name.tag.yaml punctuation"]),
    rule(palette.bracket, ["punctuation.definition.tag"]),
    rule(palette.attribute, ["entity.other.attribute-name", "meta.tag.sgml.doctype entity.name.tag"]),
    rule(palette.key, ["support.type.property-name", "meta.object-literal.key", "variable.css", "variable.scss", "variable.other.less", "support.type.vendored.property-name", "entity.name.tag.yaml", "support.type.property-name.toml", "keyword.other.definition.ini"]),
    rule(palette.selector, ["entity.other.attribute-name.class.css", "entity.other.attribute-name.id.css", "entity.other.attribute-name.pseudo-class.css", "entity.other.attribute-name.pseudo-element.css", "entity.other.attribute-name.class.mixin.css", "entity.name.tag.css", "entity.name.tag.less", "entity.name.tag.scss", "source.css entity.other.attribute-name", "source.css.scss entity.other.attribute-name", "source.css.less entity.other.attribute-name"]),
    rule(palette.string, ["support.constant.property-value", "support.constant.font-name", "support.constant.media-type"]),

    rule(palette.keyword, ["markup.heading", "entity.name.section", "markup.heading punctuation.definition.heading"], "bold"),
    rule(undefined, ["markup.bold", "strong"], "bold"),
    rule(undefined, ["markup.italic", "emphasis"], "italic"),
    rule(undefined, ["markup.strikethrough"], "strikethrough"),
    rule(undefined, ["markup.underline"], "underline"),
    rule(palette.link, ["markup.underline.link", "string.other.link"], ""),
    rule(palette.keyword, ["punctuation.definition.list.begin.markdown", "punctuation.definition.quote.begin.markdown", "markup.list punctuation.definition.list"]),
    rule(palette.inserted, ["markup.inserted", "punctuation.definition.inserted"]),
    rule(palette.deleted, ["markup.deleted", "punctuation.definition.deleted"]),
    rule(palette.changed, ["markup.changed", "meta.diff.header", "meta.diff.range"]),
    rule(palette.invalid, ["invalid", "invalid.illegal"]),
  ];
}
