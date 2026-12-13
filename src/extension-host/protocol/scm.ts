// Source control of extensions (SRS EXT-6), and what they are told of the
// app's own, which is Git. The objects of extensions stay in the host; the
// window knows a source control by a number, a group by a number in it, and
// a change by a number in that.

import type { Token } from "./rpc";
import type { IconData, UriLike } from "./services";

export interface SourceControlData {
  extension: string;
  id: string;
  label: string;
  root?: UriLike;
  count?: number;
  /** It knows what files were before. */
  quickDiff: boolean;
  commitTemplate?: string;
  /** What the input box is for. Without it, there is no button. */
  accept?: CommandData;
  status: CommandData[];
  input: { placeholder: string; enabled: boolean; visible: boolean };
}

/** The host runs it. */
export interface CommandData {
  title: string;
  tooltip?: string;
}

export interface ScmGroupData {
  handle: number;
  id: string;
  label: string;
  hideWhenEmpty: boolean;
  context?: string;
}

export interface ScmChangeData {
  uri: UriLike;
  icon?: IconData;
  tooltip?: string;
  strikethrough?: boolean;
  faded?: boolean;
  context?: string;
}

/** A repository that the app's own view shows. */
export interface GitRepositoryData {
  root: string;
  /** What is in its box for the commit message. */
  message: string;
  /** It is the active one. */
  selected: boolean;
}

export interface HostScm {
  /** The user changed what is in the input box. */
  onInput(source: number, text: string): void;
  accept(source: number): Promise<void>;
  runStatus(source: number, index: number): Promise<void>;
  open(source: number, group: number, change: number): Promise<void>;
  /** What a file was before it was changed. */
  original(source: number, uri: UriLike, token?: Token): Promise<UriLike | undefined>;
  /** All that the app's own view shows, whenever something of them changes. */
  onGit(repositories: GitRepositoryData[]): void;
}

export interface WindowScm {
  onSource(source: number, data: SourceControlData): void;
  onInput(source: number, text: string): void;
  /** All groups, in order. */
  onGroups(source: number, groups: ScmGroupData[]): void;
  /** All changes of a group. The first one has the number `first`. */
  onChanges(source: number, group: number, first: number, changes: ScmChangeData[]): void;
  onGone(source: number): void;
  /** An extension wrote a commit message for a repository of the app's own view. */
  onGitMessage(root: string, message: string): void;
}

/** What a command of a menu in the app's own Git view is given: the kinds of `Reference` to it. */
export const GIT = { source: "gitSource", group: "gitGroup", change: "gitChange" } as const;
/** Likewise for source control of extensions. */
export const SCM = { source: "scmSource", group: "scmGroup", change: "scmChange" } as const;
