// Parts of the API that are still to come. Whoever uses one is told which.

import { EventEmitter } from "./events";

export function unfinished<T extends object>(namespace: string, done: Partial<T> = {}): T {
  return new Proxy(done, {
    get(target, name) {
      if (name in target || typeof name !== "string") return Reflect.get(target, name);
      if (/^onDid|^onWill/.test(name)) return new EventEmitter().event;
      if (!/^(register|create|show|open|set|get|add|start|fetch|select|invoke|apply|find|save|as|update)/.test(name)) return undefined;
      return () => {
        throw new Error(`vscode.${namespace}.${name} does not work in Twominal Code yet.`);
      };
    },
  }) as T;
}
