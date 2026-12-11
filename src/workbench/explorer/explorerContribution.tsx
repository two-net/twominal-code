// The Explorer view container.

import { executeCommand } from "../commands";
import { product } from "../product";
import { registerViewContainer } from "../views/views";

function EmptyExplorer() {
  return (
    <div class="view-empty">
      <p>You have not yet opened a folder.</p>
      <button class="button" data-autofocus onClick={() => void executeCommand("workbench.action.files.openFolder")}>
        Open Folder
      </button>
    </div>
  );
}

function FolderExplorer() {
  return (
    <div class="view-empty">
      <p>{product.target?.name}</p>
    </div>
  );
}

export function startExplorer(): void {
  registerViewContainer({
    id: "workbench.view.explorer",
    title: "Explorer",
    icon: "files",
    order: 0,
    render: () => (product.target ? <FolderExplorer /> : <EmptyExplorer />),
  });
}
