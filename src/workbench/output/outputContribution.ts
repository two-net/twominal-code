import { h } from "preact";
import { registerCommand } from "../commands";
import { quickInput } from "../quickinput/quickinput";
import { openPanel, registerPanelView } from "../views/views";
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
  registerCommand({
    id: "workbench.action.output.show",
    title: "Show Output Channel",
    f1: false,
    run: (id: string) => {
      activeOutputChannel.value = id;
      openPanel("workbench.panel.output", false);
    },
  });
  registerCommand({
    id: "workbench.action.showOutputChannels",
    title: "Show Output Channels...",
    category: "Output",
    run: async () => {
      const items = outputChannels.peek().map((c) => ({ label: c.name, id: c.id }));
      const active = items.find((i) => i.id === activeOutputChannel.peek());
      const picked = await quickInput.pick(items, { placeholder: "Select Output Channel", activeItem: active });
      if (!picked) return;
      activeOutputChannel.value = picked.id;
      openPanel("workbench.panel.output", false);
    },
  });
}
