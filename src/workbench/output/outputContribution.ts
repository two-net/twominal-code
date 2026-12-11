import { h } from "preact";
import { registerCommand } from "../commands";
import { registerPanelView } from "../views/views";
import { OutputActions, OutputView } from "./OutputView";
import { activeOutputChannel, outputChannels } from "./output";

export function startOutput(): void {
  registerPanelView(
    {
      id: "workbench.panel.output",
      title: "Output",
      order: 30,
      render: () => h(OutputView, {}),
      actions: () => h(OutputActions, {}),
    },
    { id: "workbench.action.output.toggleOutput", title: "Toggle Output", category: "View" },
  );
  registerCommand({
    id: "workbench.output.action.clearOutput",
    title: "Clear Output",
    category: "Output",
    run: () => outputChannels.value.find((c) => c.id === activeOutputChannel.value)?.clear(),
  });
}
