// Who decides whether an agent may do something: the session's mode, what the
// user allowed for this turn, or the user now (SRS ACP-12 to ACP-14).
//
// | Request                            | Ask | Accept edits | Bypass |
// | Edit inside the workspace          | ask | allow        | allow  |
// | Edit of a guarded file             | ask | ask          | allow  |
// | Commands and everything else inside| ask | ask          | allow  |
// | Anything that names a path outside | ask | ask          | allow  |
//
// Bypass is what the agents' own modes that do not ask are: it asks for
// nothing, also outside the workspace. It is only for a folder the user
// trusts (SEC-2).

import { plural, t } from "../base/l10n";
import type { Operation } from "./operations";
import type { PermissionOption, ToolKind } from "./protocol/types";
import type { PermissionMode } from "./transcript";

export const PERMISSION_MODES: readonly { id: PermissionMode; label: string; description: string }[] = [
  { id: "ask", label: t("Ask"), description: t("Asks before every change and command") },
  { id: "acceptEdits", label: t("Accept Edits"), description: t("Edits files in the workspace without asking, and asks for the rest") },
  { id: "bypass", label: t("Bypass"), description: t("Does everything without asking, also outside the workspace") },
];

const STRICTNESS: readonly PermissionMode[] = ["ask", "acceptEdits", "bypass"];

/** The mode of the two that asks more. */
export const stricter = (a: PermissionMode, b: PermissionMode): PermissionMode => (STRICTNESS.indexOf(a) <= STRICTNESS.indexOf(b) ? a : b);

/**
 * What an "allow for this turn" covers: every operation of the kind, or, for
 * what is outside the workspace or guarded, only this very operation.
 */
export function turnScope(operation: Operation): { key: string; exact: boolean } {
  const { kind, command, targets, title } = operation;
  if (targets.some((target) => target.outside || target.guarded)) {
    return { key: JSON.stringify([kind, command ?? "", targets.map((target) => target.real).sort()]), exact: true };
  }
  // Tools of every sort call themselves "other": this one, not all of them.
  if (kind === "other" || kind === "think") return { key: JSON.stringify([kind, title]), exact: true };
  return { key: kind, exact: false };
}

const TURN_LABELS: Partial<Record<ToolKind, string>> = {
  read: t("Allow Reading for This Turn"),
  edit: t("Allow Edits for This Turn"),
  delete: t("Allow Deleting for This Turn"),
  move: t("Allow Moving Files for This Turn"),
  search: t("Allow Searching for This Turn"),
  execute: t("Allow Commands for This Turn"),
  fetch: t("Allow Web Access for This Turn"),
};

export function turnLabel(operation: Operation): string {
  const { exact } = turnScope(operation);
  if (!exact) return TURN_LABELS[operation.kind] ?? t("Allow This for This Turn");
  if (operation.command !== undefined) return t("Allow This Command for This Turn");
  if (operation.targets.length) return plural(operation.targets.length, "Allow This File for This Turn", "Allow These Files for This Turn");
  return t("Allow This Tool for This Turn");
}

/** Who allows an operation; undefined if the user is to be asked. */
export function allowedBy(operation: Operation, mode: PermissionMode, turn: ReadonlySet<string>): "turn" | "mode" | undefined {
  // Leaving a plan to carry it out is the user's call.
  if (operation.kind === "switch_mode") return undefined;
  if (turn.has(turnScope(operation).key)) return "turn";
  if (mode === "bypass") return "mode";
  const { targets } = operation;
  if (targets.some((target) => target.outside)) return undefined;
  if (mode === "acceptEdits" && operation.kind === "edit" && targets.length > 0 && !targets.some((target) => target.guarded)) return "mode";
  return undefined;
}

/** How a request is put to the user. */
export interface Choices {
  /** The agent's "allow once", behind this app's Allow buttons. */
  allow?: PermissionOption;
  reject?: PermissionOption;
  /** The agent's other options, in its own words. */
  more: PermissionOption[];
}

/**
 * Sorts the agent's options. Most requests have one way to allow once, which
 * also answers "for this turn": this app keeps the turn's scope itself, and
 * never gives an agent a lasting permission in silence. A request with
 * several ways is a question of its own, such as how to carry out a plan, and
 * is asked as the agent put it.
 */
export function choicesOf(options: readonly PermissionOption[], kind: ToolKind): Choices {
  const once = options.filter((option) => option.kind === "allow_once");
  const reject = options.find((option) => option.kind === "reject_once");
  if (kind === "switch_mode" || once.length !== 1) return { more: [...options] };
  return { allow: once[0], ...(reject ? { reject } : {}), more: options.filter((option) => option !== once[0] && option !== reject) };
}
