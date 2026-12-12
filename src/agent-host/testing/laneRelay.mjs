#!/usr/bin/env node
// What `twominal-code --lane-tools` does in the app: passes lines between an
// agent and the app. See src-tauri/src/platform/lane_tools.rs.

import { connect } from "node:net";

const [port, token] = process.env.TWOMINAL_LANE_TOOLS.split(":");
const app = connect(Number(port), "127.0.0.1", () => {
  app.write(`${token}\n`);
  process.stdin.pipe(app);
  app.pipe(process.stdout);
});
app.on("close", () => process.exit(0));
app.on("error", () => process.exit(1));
