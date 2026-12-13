// Instead of @vscode/fs-copyfile, which has a program of its own for each
// system. Node.js can copy files as well.

export { copyFile, cp } from "node:fs/promises";
