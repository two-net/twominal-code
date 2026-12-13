// The contribution point for kinds of terminals (SRS EXT-5). The extension
// says what to start when one is wanted.

import { toDisposable, DisposableStore } from "../../base/event";
import { contributedProfiles, type ContributedProfile } from "../terminal/terminalService";
import { commandIcon, programsRun } from "./commandPoints";
import { contributionPoint, isObject, objects, text } from "./contributions";

export function registerTerminalPoints(): void {
  contributionPoint("terminal", (extension, value) => {
    const store = new DisposableStore();
    if (!programsRun() || !isObject(value)) return store;
    for (const profile of objects(value.profiles)) {
      const id = text(profile.id);
      const title = text(profile.title);
      if (!id || !title) {
        extension.warn("A terminal profile needs an id and a title.");
        continue;
      }
      // Here an icon of the app may also stand without "$()".
      const plain = text(profile.icon);
      const icon = plain && /^[a-z0-9-]+$/i.test(plain) ? plain : commandIcon(extension, profile.icon);
      const entry: ContributedProfile = { id, title, extension: extension.id, icon, color: text(profile.color) };
      contributedProfiles.value = [...contributedProfiles.peek(), entry];
      store.add(toDisposable(() => (contributedProfiles.value = contributedProfiles.peek().filter((one) => one !== entry))));
    }
    return store;
  });
}
