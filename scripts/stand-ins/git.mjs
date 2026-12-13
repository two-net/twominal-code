// Instead of the modules of VS Code's Git extension that show something or
// watch on their own. Twominal Code has its own Source Control view, with the
// colours in the Explorer, the timeline and the files of Git that go with it.
// The extension is there for what others do with its API.

class Quiet {
  dispose() {}
}
const none = () => ({ dispose() {} });

// What its source control would show. Nobody looks at that one.
export class ActionButton extends Quiet {
  onDidChange = none;
  button = undefined;
}
export class StatusBarCommands extends Quiet {
  onDidChange = none;
  commands = [];
}
export class GitArtifactProvider extends Quiet {}
export class GitCommitInputBoxDiagnosticsManager extends Quiet {}
export class GitCommitInputBoxCodeActionsProvider extends Quiet {}

export class GitDecorations extends Quiet {}
export class GitBlameController extends Quiet {}
export class GitTimelineProvider extends Quiet {}
/** No entry of a timeline is one of these. */
export class GitTimelineItem {
  static is = () => false;
}
/** Files at a commit: src/workbench/scm/gitTexts.ts has them, at the same addresses. */
export class GitFileSystemProvider extends Quiet {}
export class GitEditSessionIdentityProvider extends Quiet {}

/** Terminals stay as the user has them. */
export class TerminalEnvironmentManager extends Quiet {}
export class TerminalShellExecutionManager extends Quiet {}

/** Asks after a while whether to fetch, or fetches. */
export class AutoFetcher extends Quiet {}
