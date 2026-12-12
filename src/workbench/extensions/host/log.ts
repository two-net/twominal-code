// The log of the extension host: an output channel that stays from one run
// of the host to the next.

import type { LogLevelName } from "../../../extension-host/protocol/services";
import { getOutputChannel } from "../../output/output";

export const LOG_CHANNEL = "extension-host";

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
export function logLine(level: LogLevelName, text: string, extension?: string): void {
  const now = new Date();
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
  getOutputChannel(LOG_CHANNEL, "Extension Host").append(`${time} [${level}]${extension ? ` [${extension}]` : ""} ${text}\n`);
}
