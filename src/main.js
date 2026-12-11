// Fills the welcome view from what the app injected into this window
// (see src-tauri/src/workspace_windows.rs). Text only: never innerHTML,
// because file names are arbitrary.
const info = window.__TWOMINAL__ ?? { productName: "Twominal Code", version: "", target: null };

const version = document.getElementById("version");
version.textContent = info.version ? `Version ${info.version}` : "";

if (info.target) {
  const { path, kind, exists } = info.target;
  const label = kind === "folder" ? "Folder" : exists ? "File" : "New file";
  document.getElementById("target-kind").textContent = label;
  document.getElementById("target-path").textContent = path;
  document.getElementById("target").hidden = false;
  document.getElementById("hint").hidden = true;
}
