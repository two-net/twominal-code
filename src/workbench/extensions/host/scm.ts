// Source control of extensions (SRS EXT-6), as the Source Control view and
// the change bars in editors show it.

import { effect, signal } from "@preact/signals";
import type { monaco } from "../../../editor-core/monaco";
import type { HostRun } from "../../../extension-host/client/hostClient";
import { Reference } from "../../../extension-host/client/sharedTypes";
import { SCM, type WindowScm } from "../../../extension-host/protocol/scm";
import { scm } from "../../scm/scmService";
import { addSource, type ScmSource, type SourceGroup } from "../../scm/sources";
import { iconOf } from "./quickInputs";

/** VS Code's Git extension, which is there for others, has the same messages as this window's view. */
export function followGit({ host, store }: HostRun): void {
  store.add({ dispose: effect(() => host.scm.onGit(scm.repositories.value.map((repository) => ({ root: repository.root, message: repository.input.value, selected: repository === scm.repository.value })))) });
}

export function scmServices({ host, store }: HostRun): WindowScm {
  const known = new Map<number, ScmSource & { dispose(): void }>();
  store.add({ dispose: () => known.forEach((source) => source.dispose()) });

  return {
    onSource: (handle, { extension, quickDiff, root, ...rest }) => {
      const info = { ...rest, root: root as monaco.Uri | undefined };
      const before = known.get(handle);
      if (before) {
        // First, as whoever hears of the rest looks at it.
        before.original = quickDiff ? originalOf(handle) : undefined;
        before.info.value = info;
        return;
      }
      const source: ScmSource = {
        key: `${extension}:${handle}`,
        info: signal(info),
        message: signal(""),
        groups: signal([]),
        argument: new Reference(SCM.source, handle),
        setMessage: (text) => {
          source.message.value = text;
          host.scm.onInput(handle, text);
        },
        accept: () => host.scm.accept(handle),
        runStatus: (index) => host.scm.runStatus(handle, index),
        open: (group, change) => host.scm.open(handle, group.handle, change.id),
        original: quickDiff ? originalOf(handle) : undefined,
      };
      known.set(handle, Object.assign(source, addSource(source)));
    },
    onInput: (handle, text) => {
      const source = known.get(handle);
      if (source) source.message.value = text;
    },
    onGroups: (handle, groups) => {
      const source = known.get(handle);
      if (!source) return;
      const changes = new Map(source.groups.peek().map((group) => [group.handle, group.changes]));
      source.groups.value = groups.map((group): SourceGroup => ({ ...group, argument: new Reference(SCM.group, [handle, group.handle]), changes: changes.get(group.handle) ?? [] }));
    },
    onChanges: (handle, group, first, changes) => {
      const source = known.get(handle);
      if (!source) return;
      const now = changes.map(({ uri, icon, ...rest }, i) => ({ ...rest, id: first + i, uri: uri as monaco.Uri, icon: icon && iconOf(icon), argument: new Reference(SCM.change, [handle, group, first + i]) }));
      source.groups.value = source.groups.peek().map((one) => (one.handle === group ? { ...one, changes: now } : one));
    },
    onGone: (handle) => {
      known.get(handle)?.dispose();
      known.delete(handle);
    },
    onGitMessage: (root, message) => {
      const repository = scm.repositories.peek().find((one) => one.root === root);
      if (repository) repository.input.value = message;
    },
  };

  function originalOf(handle: number): ScmSource["original"] {
    return async (uri) => (await host.scm.original(handle, uri)) as monaco.Uri | undefined;
  }
}
