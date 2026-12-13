// Views to go to by name: "view " lists what the side bars and the panel can
// show, the views in them, the terminals and the output channels.

import { fuzzyMatch } from "../../base/filters";
import { executeCommand, registerCommand } from "../commands";
import { outputChannels } from "../output/output";
import { showTerminal, terminalGroups } from "../terminal/terminalService";
import { namedPanes } from "../views/paneRegistry";
import { containersIn, openPanel, openViewContainer, panelViews } from "../views/views";
import { currentQuickInput, quickInput, registerQuickAccessProvider, type QuickPickItem } from "./quickinput";

const PREFIX = "view ";

interface ViewItem extends QuickPickItem {
  /** Where it is. */
  place: string;
  open: () => unknown;
}

function views(): ViewItem[] {
  const [side, secondary] = [containersIn("sideBar"), containersIn("secondarySideBar")];
  const containers = [...side, ...secondary, ...containersIn("panel")];
  return [
    ...side.map(({ id, title }) => ({ label: title, place: "Side Bar", open: () => openViewContainer(id, true) })),
    ...panelViews.value.map(({ id, title }) => ({ label: title, place: "Panel", open: () => openPanel(id) })),
    ...secondary.map(({ id, title }) => ({ label: title, place: "Secondary Side Bar", open: () => openViewContainer(id, true) })),
    ...containers.flatMap(({ id, title }) => namedPanes(id).map((pane) => ({ label: pane.name, place: title, open: pane.open }))),
    ...terminalGroups.value.flatMap((group, i) => group.instances.value.map((terminal, j) => ({ label: `${i + 1}.${j + 1}: ${terminal.title.value}`, place: "Terminal", open: () => showTerminal(terminal) }))),
    ...outputChannels.value.map(({ id, name }) => ({ label: name, place: "Output", open: () => executeCommand("workbench.action.output.show", id) })),
  ];
}

function provide(filter: string): ViewItem[] {
  let last: string | undefined;
  return views().flatMap((item) => {
    const match = fuzzyMatch(filter, item.label);
    if (!match && !fuzzyMatch(filter, item.place)) return [];
    const separator = item.place === last ? undefined : item.place;
    last = item.place;
    return [{ ...item, separator, highlights: match ? { label: match.ranges } : undefined }];
  });
}

export function startViewQuickAccess(): void {
  registerQuickAccessProvider({
    prefix: PREFIX,
    placeholder: "Type the name of a view, output channel or terminal to open.",
    help: "Open View",
    provide,
    accept: (item) => void (item as ViewItem).open(),
  });
  registerCommand({ id: "workbench.action.openView", title: "Open View", category: "View", run: () => quickInput.show(PREFIX) });
  // Held open by its key, and pressed again for the next one.
  registerCommand({
    id: "workbench.action.quickOpenView",
    title: "Quick Open View",
    category: "View",
    f1: false,
    run: () => {
      const session = currentQuickInput.peek();
      if (session?.value.peek().startsWith(PREFIX)) quickInput.navigate(1);
      else quickInput.show(PREFIX, { quickNavigate: true });
    },
  });
}
