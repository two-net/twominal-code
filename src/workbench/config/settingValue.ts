import { configuration, type ConfigScope } from "./configuration";

/** A setting's value, or `fallback` while it is unset or unregistered. */
export function settingValue<T>(key: string, fallback: T, scope?: ConfigScope): T {
  const value = configuration.get<T | undefined>(key, scope);
  return value === undefined || value === null ? fallback : value;
}
