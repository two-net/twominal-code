// What went wrong with an agent, and what to do about it (SRS ACP-10).

import { t } from "../base/l10n";
import { errorMessage, isPlatformError } from "../platform/ipc";
import { AuthRequiredError, SessionNotFoundError, UnsupportedVersionError, type AuthMethod } from "./protocol/types";

export interface Problem {
  kind: "signIn" | "install" | "update" | "node" | "ended" | "cannotResume" | "failed";
  message: string;
  /** What to do, as a sentence. */
  advice?: string;
  /** For "signIn": the ways the agent offers. */
  methods?: readonly AuthMethod[];
}

export class ProblemError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.message);
  }
}

export const NODE_ADVICE = t("Install Node.js from nodejs.org, then restart Twominal Code.");
export const UV_ADVICE = t("Install uv from docs.astral.sh/uv, then restart Twominal Code.");

/** An installation that failed, in words that say what to do. */
export function installProblem(error: unknown): { message: string; advice?: string } {
  const message = errorMessage(error);
  if (isPlatformError(error, "ENONODE") || isPlatformError(error, "ENODEVERSION")) return { message: sentence(message), advice: NODE_ADVICE };
  if (isPlatformError(error, "ENOUV")) return { message: sentence(message), advice: UV_ADVICE };
  if (isPlatformError(error, "ENET")) return { message: sentence(message), advice: t("Check the network connection and try again.") };
  return { message: sentence(message) };
}

export function sentence(text: string): string {
  const trimmed = text.trim();
  return trimmed && trimmed[0].toUpperCase() + trimmed.slice(1) + (/[.!?…:)\]}]$/.test(trimmed) ? "" : ".");
}

/** Why a session could not start, go on or finish its turn. */
export function problemOf(error: unknown, agent: { name: string; update?: string }, methods: readonly AuthMethod[] = []): Problem {
  if (error instanceof ProblemError) return error.problem;
  if (error instanceof AuthRequiredError) {
    return {
      kind: "signIn",
      message: t("{0} is not signed in.", agent.name),
      advice: methods.length ? t("Sign in with {0}'s own sign-in. Twominal Code does not see or keep your credentials.", agent.name) : t("Sign in with the agent's own command, then try again."),
      methods,
    };
  }
  if (error instanceof UnsupportedVersionError) {
    return { kind: "update", message: error.message, advice: agent.update ? t("Update {0} to {1} on the Agents page.", agent.name, agent.update) : t("Check for updates of the agent and of Twominal Code.") };
  }
  if (error instanceof SessionNotFoundError) {
    return { kind: "cannotResume", message: t("{0} no longer has this session.", agent.name), advice: t("Start a new thread to go on.") };
  }
  if (isPlatformError(error, "ENOENT")) {
    return { kind: "failed", message: sentence(error.message), advice: t("Check the agent's command in the Agents settings.") };
  }
  return {
    kind: "failed",
    message: sentence(errorMessage(error)),
    ...(agent.update ? { advice: t("Version {0} of {1} is available. Update it on the Agents page if this goes on.", agent.update, agent.name) } : {}),
  };
}

/** A process that ended by itself. `log` is the last it wrote to stderr. */
export function endedProblem(name: string, code: number | null, signal: number | null, log: readonly string[]): Problem {
  const how = signal !== null ? t("signal {0}", signal) : code === null ? t("no exit code") : t("exit code {0}", code);
  const last = log.filter((line) => line.trim()).slice(-3);
  return {
    kind: "ended",
    message: [t("{0} ended unexpectedly ({1}).", name, how), ...last].join("\n"),
    advice: t("Restart it to go on. The other sessions are not affected."),
  };
}
