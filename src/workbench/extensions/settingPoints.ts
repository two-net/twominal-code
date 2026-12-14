// The contribution points for settings: an extension's own, and other
// defaults for those that exist (SRS EXT-5).

import { DisposableStore } from "../../base/event";
import { t } from "../../base/l10n";
import { contributeDefaults, contributeSettings, type SettingSchema, type SettingScope, type SettingType } from "../config/schema";
import { contributionPoint, isObject, objects, text, type Contributor, type Json } from "./contributions";

const TYPES: readonly string[] = ["boolean", "string", "number", "integer", "array", "object", "null"] satisfies SettingType[];
const SCOPES: readonly string[] = ["application", "machine", "application-machine", "window", "machine-overridable", "resource", "language-overridable"] satisfies SettingScope[];
const EMPTY: Record<SettingType, unknown> = { boolean: false, string: "", number: 0, integer: 0, array: [], object: {}, null: null };

const numberOr = (value: unknown, other: number) => (typeof value === "number" ? value : other);
const texts = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.map((v) => (typeof v === "string" ? v : "")) : undefined);

/** One setting as a manifest declares it. */
export function settingFrom(key: string, property: Json, category: string, extension: string): SettingSchema {
  const { type, scope } = property;
  const types = (Array.isArray(type) ? type : [type]).filter((t): t is SettingType => TYPES.includes(t as string));
  const choices = Array.isArray(property.enum) ? (property.enum as SettingSchema["enum"]) : undefined;
  return {
    key,
    type: types.length === 1 ? types[0] : types,
    default: property.default !== undefined ? property.default : types.length ? structuredClone(EMPTY[types[0]]) : null,
    description: text(property.markdownDescription) ?? text(property.description) ?? "",
    enum: choices?.length ? choices : undefined,
    enumDescriptions: texts(property.markdownEnumDescriptions) ?? texts(property.enumDescriptions),
    enumLabels: texts(property.enumItemLabels),
    minimum: typeof property.minimum === "number" ? property.minimum : undefined,
    maximum: typeof property.maximum === "number" ? property.maximum : undefined,
    scope: SCOPES.includes(scope as string) ? (scope as SettingScope) : "window",
    restricted: property.restricted === true || undefined,
    hidden: property.included === false || undefined,
    multiline: property.editPresentation === "multilineText" || undefined,
    deprecated: text(property.markdownDeprecationMessage) ?? text(property.deprecationMessage),
    category,
    extension,
    json: property,
  };
}

/** All settings of an extension, in the order its author wants. */
export function settingsFrom(extension: Pick<Contributor, "id" | "name">, value: unknown): SettingSchema[] {
  const byOrder = <T>(list: T[], order: (one: T) => unknown) => list.sort((a, b) => numberOr(order(a), Infinity) - numberOr(order(b), Infinity) || 0);
  return byOrder(objects(value), (block) => block.order).flatMap((block) => {
    const category = `${t("Extensions")} › ${(text(block.title) ?? extension.name).replaceAll(" › ", " ")}`;
    const properties = Object.entries(isObject(block.properties) ? block.properties : {}).filter((entry): entry is [string, Json] => isObject(entry[1]));
    return byOrder(properties, ([, property]) => property.order).map(([key, property]) => settingFrom(key, property, category, extension.id));
  });
}

export function registerSettingPoints(): void {
  contributionPoint("configuration", (extension, value) => {
    const added = contributeSettings(settingsFrom(extension, value));
    // The app's own extensions may have the same ones as the app.
    if (added.taken.length && !extension.builtin) extension.warn(`These settings exist already: ${added.taken.join(", ")}.`);
    return added;
  });

  contributionPoint("configurationDefaults", (extension, value) => {
    const store = new DisposableStore();
    if (isObject(value)) store.add(contributeDefaults(value));
    else extension.warn("configurationDefaults needs an object.");
    return store;
  });
}
