// Parts of the API that are still to come. Whoever uses one is told which,
// and so is the log, as many extensions keep such an error to themselves.

import { currentExtension } from "../extension";
import { EventEmitter } from "./events";

const told = new Set<string>();

export function unfinished<T extends object>(namespace: string, done: Partial<T> = {}): T {
  return new Proxy(done, {
    get(target, name) {
      if (name in target || typeof name !== "string") return Reflect.get(target, name);
      if (/^onDid|^onWill/.test(name)) return new EventEmitter().event;
      if (!/^(register|create|show|open|set|get|add|start|fetch|select|invoke|apply|find|save|as|update)/.test(name)) return undefined;
      return () => {
        const text = `vscode.${namespace}.${name} does not work in Twominal Code yet.`;
        const key = `${currentExtension()?.id} ${text}`;
        if (!told.has(key)) console.warn(text);
        told.add(key);
        throw new Error(text);
      };
    },
  }) as T;
}
