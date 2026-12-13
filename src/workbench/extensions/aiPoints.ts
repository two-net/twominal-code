// What manifests say about AI (SRS EXT-5, EXT-15): tools and tool servers for
// agents, and participants that answer in threads of their own.

import { DisposableStore, toDisposable } from "../../base/event";
import { contributedServers, contributedTools, type ContributedTool } from "../agents/extensionAi";
import { contributedParticipants, type ContributedParticipant } from "../agents/participants";
import { watchContextKeys } from "../menus";
import { contributionPoint, isObject, objects, text } from "./contributions";

export function registerAiPoints(): void {
  contributionPoint("languageModelTools", (extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const name = text(entry.name);
      // Agents take no others.
      if (!name || !/^[\w-]+$/.test(name)) {
        extension.warn(`A tool for agents needs a name of letters, digits, "-" and "_", not ${JSON.stringify(entry.name)}.`);
        continue;
      }
      if (contributedTools.peek().some((one) => one.name === name)) {
        extension.warn(`There is a tool ${name} already.`);
        continue;
      }
      const when = text(entry.when);
      const tool: ContributedTool = {
        name,
        title: text(entry.displayName) ?? name,
        description: text(entry.modelDescription) ?? "",
        about: text(entry.userDescription),
        from: extension.name,
        when,
        ...(isObject(entry.inputSchema) ? { schema: entry.inputSchema } : {}),
      };
      watchContextKeys(when);
      contributedTools.value = [...contributedTools.peek(), tool];
      store.add(toDisposable(() => (contributedTools.value = contributedTools.peek().filter((one) => one !== tool))));
    }
    return store;
  });

  contributionPoint("mcpServerDefinitionProviders", (extension, value) => {
    const own = objects(value).flatMap((entry) => (text(entry.id) ? [{ id: text(entry.id)!, extension: extension.id }] : []));
    contributedServers.value = [...contributedServers.peek(), ...own];
    return toDisposable(() => (contributedServers.value = contributedServers.peek().filter((one) => !own.includes(one))));
  });

  contributionPoint("chatParticipants", (extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const [id, name] = [text(entry.id), text(entry.name)];
      if (!id || !name) {
        extension.warn("A chat participant needs an id and a name.");
        continue;
      }
      if (contributedParticipants.peek().some((one) => one.id === id)) {
        extension.warn(`There is a chat participant ${id} already.`);
        continue;
      }
      const when = text(entry.when);
      const commands = objects(entry.commands ?? []).flatMap((command) => {
        const called = text(command.name);
        if (!called) return [];
        watchContextKeys(text(command.when));
        return [{ name: called, description: text(command.description) ?? "", sample: text(command.sampleRequest), when: text(command.when) }];
      });
      const participant: ContributedParticipant = { id, name, title: text(entry.fullName) ?? name, description: text(entry.description) ?? "", extension: extension.id, from: extension.name, commands, when };
      watchContextKeys(when);
      contributedParticipants.value = [...contributedParticipants.peek(), participant];
      store.add(toDisposable(() => (contributedParticipants.value = contributedParticipants.peek().filter((one) => one !== participant))));
    }
    return store;
  });
}
